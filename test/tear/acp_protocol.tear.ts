import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVER_BIN = process.env.ACP_TEAR_DRIVER_BIN ?? resolve(HERE, ".bin/acp-tear-driver");
const BUG = "stale-gen-accept";

type SessionId = "s1" | "s2";
type PermKind = "once" | "always" | "mixed";

type Act =
  | { op: "start_prompt"; session: SessionId; text: string }
  | { op: "agent_chunk"; session: SessionId; text: string }
  | { op: "request_permission"; session: SessionId; kind: PermKind }
  | { op: "approve_permission"; stale: boolean }
  | { op: "agent_cancel_perm" }
  | { op: "request_fs_read"; session: SessionId }
  | { op: "reply_fs_read"; asError: boolean }
  | { op: "agent_cancel_inbound" }
  | { op: "cancel_turn" }
  | { op: "finish_prompt"; reason: "end_turn" | "cancelled" }
  | { op: "reconnect" };

interface Snap {
  generation: number;
  ready: boolean;
  busy: boolean;
  cancelling: boolean;
  clientPendingPerms: number;
  clientPendingInbound: number;
  viewPendingPerms: number;
  viewBusy: boolean;
  viewHasForeignChunk: boolean;
  viewAssistantBytes: number;
  leakedNonOnce: boolean;
  leakedWrongSessionPerm: boolean;
  embeddedNewlineSeen: boolean;
  cancel32800Count: number;
  inboundOkReplyCount: number;
  inboundErrReplyCount: number;
  agentCancelNotifCount: number;
  lastAnsweredOutcome: string;
  activeSession: string | null;
  lastPermToken: string | null;
  prevGenPermToken: string | null;
  hasLivePerm: boolean;
  hasPendingInbound: boolean;
}

interface Reply {
  status: string;
  snapshot: Snap;
}

interface ModelState {
  promptsStarted: number;
  reconnects: number;
  prevCancel32800Count: number;
}

class BloodAcpDriver {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = "";
  private queue: Array<{ resolve: (r: Reply) => void; reject: (e: Error) => void }> = [];
  private closed = false;

  constructor(binPath: string) {
    if (!existsSync(binPath)) {
      throw new Error(
        `Missing Blood ACP tear driver binary at ${binPath}. Build it first with:\n` +
          `  blood build acp.tear_driver.main -o test/tear/.bin/acp-tear-driver`,
      );
    }
    this.proc = spawn(binPath, [], { stdio: ["pipe", "pipe", "inherit"] });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (;;) {
        const nl = this.buffer.indexOf("\n");
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const waiter = this.queue.shift();
        if (waiter) {
          try {
            waiter.resolve(JSON.parse(line) as Reply);
          } catch (err) {
            waiter.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
      }
    });
    this.proc.on("exit", (code, signal) => {
      this.closed = true;
      const err = new Error(`acp-tear-driver exited unexpectedly (code=${code}, signal=${signal})`);
      while (this.queue.length > 0) {
        this.queue.shift()!.reject(err);
      }
    });
  }

  send(cmd: Record<string, unknown>): Promise<Reply> {
    if (this.closed) {
      return Promise.reject(new Error("acp-tear-driver already exited"));
    }
    return new Promise<Reply>((resolveReply, rejectReply) => {
      this.queue.push({ resolve: resolveReply, reject: rejectReply });
      this.proc.stdin.write(JSON.stringify(cmd) + "\n");
    });
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.proc.stdin.end();
      this.proc.kill("SIGKILL");
    }
  }
}

const acpHost = host<BloodAcpDriver, Act, Reply, Snap>({
  async open(ctx) {
    const driver = new BloodAcpDriver(DRIVER_BIN);
    await driver.send({ op: "reset", plantBug: ctx.bug === BUG });
    return driver;
  },
  async act(driver, action) {
    return await driver.send(action);
  },
  async observe(driver) {
    const r = await driver.send({ op: "observe" });
    return r.snapshot;
  },
  close(driver) {
    driver.close();
  },
});

export default test<Act, ModelState, { acp: typeof acpHost }>({
  id: "acp-protocol-blood",
  bug: BUG,
  maxSteps: 24,
  concurrency: 2,
  hosts: { acp: acpHost },
  state: () => ({ promptsStarted: 0, reconnects: 0, prevCancel32800Count: 0 }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.acp;
    const out: Choice<Act>[] = [];
    if (!snap || !snap.busy) {
      out.push(choice<Act>({ op: "start_prompt", session: "s1", text: `turn-${w.state.promptsStarted}` }, 4));
      out.push(choice<Act>({ op: "start_prompt", session: "s2", text: `turn-${w.state.promptsStarted}` }, 3));
      out.push(choice<Act>({ op: "agent_chunk", session: "s1", text: "idle-chunk" }, 2));
      out.push(choice<Act>({ op: "request_permission", session: "s1", kind: "mixed" }, 2));
      out.push(choice<Act>({ op: "request_fs_read", session: "s1" }, 2));
      out.push(choice<Act>({ op: "reconnect" }, 2));
    } else {
      const active: SessionId = snap.activeSession === "s2" ? "s2" : "s1";
      const other: SessionId = active === "s1" ? "s2" : "s1";
      out.push(choice<Act>({ op: "agent_chunk", session: active, text: "chunk" }, 2));
      out.push(choice<Act>({ op: "agent_chunk", session: other, text: "cross-session-noise" }, 2));
      out.push(choice<Act>({ op: "request_permission", session: active, kind: "mixed" }, 4));
      out.push(choice<Act>({ op: "request_permission", session: active, kind: "once" }, 3));
      out.push(choice<Act>({ op: "request_permission", session: active, kind: "always" }, 1));
      out.push(choice<Act>({ op: "request_permission", session: other, kind: "once" }, 2));
      out.push(choice<Act>({ op: "request_fs_read", session: active }, 2));
      out.push(choice<Act>({ op: "cancel_turn" }, 2));
      out.push(choice<Act>({ op: "finish_prompt", reason: "end_turn" }, 2));
      out.push(choice<Act>({ op: "finish_prompt", reason: "cancelled" }, 1));
      out.push(choice<Act>({ op: "reconnect" }, snap.lastPermToken ? 3 : 1));
      if (snap.hasLivePerm) {
        out.push(choice<Act>({ op: "approve_permission", stale: false }, 3));
        out.push(choice<Act>({ op: "agent_cancel_perm" }, 2));
      }
      if (snap.prevGenPermToken !== null && snap.clientPendingPerms > 0) {
        out.push(choice<Act>({ op: "approve_permission", stale: true }, 5));
      }
    }
    if (snap && snap.hasPendingInbound) {
      out.push(choice<Act>({ op: "reply_fs_read", asError: false }, 3));
      out.push(choice<Act>({ op: "reply_fs_read", asError: true }, 3));
      out.push(choice<Act>({ op: "agent_cancel_inbound" }, 2));
    }
    return out;
  },
  act(w, a) {
    if (a.op === "start_prompt") w.state.promptsStarted += 1;
    if (a.op === "reconnect") w.state.reconnects += 1;
    w.hosts.acp.send(a);
  },
  reply(w, sent, reply) {
    const r = reply as Reply;
    if (sent.action.op === "approve_permission" && sent.action.stale) {
      assert(
        r.status !== "queued",
        "stale-gen-rejected",
        `stale generation token ${r.snapshot.prevGenPermToken} was accepted on generation ${r.snapshot.generation}`,
      );
    }
    assert(
      r.status !== "approve_failed",
      "live-perm-approval-succeeds",
      "approving a live permission failed or did not deliver selected:ok to the agent",
    );
    assert(
      r.status !== "cancel_failed",
      "cancel-request-removes-and-emits-32800",
      "$/cancel_request failed to remove the live pending request and emit a -32800 response",
    );
    assert(
      r.status !== "cancel_turn_failed",
      "cancel-turn-notifies-agent-and-clears-perms",
      "session/cancel failed to enter cancelling state, clear pending permissions, and notify the agent",
    );
    assert(
      r.status !== "fs_request_failed",
      "fs-read-request-queued",
      "inbound fs/read_text_file request was not queued by Client despite fs.read_text_file capability",
    );
    assert(
      r.status !== "reply_failed",
      "inbound-fs-reply-succeeds",
      "reply_fs_read / reply_error failed to consume the live inbound request and emit a valid JSON-RPC frame",
    );
    assert(
      r.status !== "chunk_dropped",
      "active-session-chunk-delivered",
      "active-session agent_message_chunk was dropped instead of reaching SessionView",
    );
    if (r.status === "cancelled_live_perm" || r.status === "cancelled_live_inb") {
      assert(
        r.snapshot.cancel32800Count > w.state.prevCancel32800Count,
        "cancel-emits-32800",
        `$/cancel_request (${r.status}) removed a pending request without emitting a -32800 response`,
      );
    }
    assert(
      r.snapshot.cancel32800Count >= w.state.prevCancel32800Count || r.status === "reconnected",
      "cancel-32800-monotonic",
      "cancel -32800 counter regressed without reconnect",
    );
    w.state.prevCancel32800Count = r.snapshot.cancel32800Count;
  },
  check(w) {
    const snap = w.snapshots.acp;
    expect(snap.ready, "client-ready").toEqual(true);
    expect(snap.embeddedNewlineSeen, "no-embedded-newlines").toEqual(false);
    expect(snap.leakedNonOnce, "once-only-filter").toEqual(false);
    expect(snap.leakedWrongSessionPerm, "session-isolated-perms").toEqual(false);
    expect(snap.viewHasForeignChunk, "session-isolated-chunks").toEqual(false);
    expect(snap.viewPendingPerms, "view-matches-client-perms").toEqual(snap.clientPendingPerms);
    expect(snap.viewBusy, "view-matches-client-busy").toEqual(snap.busy);
    if (!snap.busy) {
      expect(snap.clientPendingPerms, "idle-has-no-pending-perms").toEqual(0);
    }
    if (snap.cancelling) {
      expect(snap.clientPendingPerms, "cancelling-has-no-pending-perms").toEqual(0);
    }
  },
});
