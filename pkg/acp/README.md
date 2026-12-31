# `pkg/acp`, `pkg/acp/stdio`, and `pkg/web/acp`

First-class, pure-Blood Agent Client Protocol (ACP v1) implementation built on `pkg/jsonrpc`:

- **`pkg/acp` (`namespace acp`, `caps: []`)** — zero-`unsafe`, sans-I/O ACP v1 protocol core (compiles to native and freestanding `wasm32-unknown-unknown`):
  - Wire types and strict camelCase/discriminated-union JSON codecs for `initialize`, `authenticate`, `session/new`, `session/load`, `session/set_mode`, `session/set_config_option`, `session/prompt`, `session/cancel`, `$/cancel_request`, `session/update`, `session/request_permission`, `fs/*`, and `terminal/*`.
  - MCP server descriptors (`McpServer.stdio`, `McpServer.http`, `McpServer.sse`) and multimodal content blocks (`text`, `image`, `audio`, `resource_link`, embedded `resource`).
  - Bounded NDJSON `LineFramer` (CRLF stripping, blank-line skipping, O(1) overlong-line discard, EOF flush, outbound embedded-newline check).
  - Bidirectional `acp.Client` state machine: enforces `protocolVersion == 1`, rejects JSON-RPC batches with `-32600`, guards prompt content blocks against negotiated `AgentCapabilities`, supports `PermissionFilter.OnceOnly` (`allow_once`/`reject_once`), `reject_all_permissions` (isolated proposals), automatic permission cancellation on idle/cancel/turn-end/close, and automatic `-32601` replies for unadvertised client methods.
  - Symmetric `acp.Agent` state machine for building Blood-native ACP v1 agents and deterministic zero-I/O round-trip tests.
  - Built-in local provider presets (`default_presets()`: OpenCode, Codex, Claude Code, Gemini CLI, Grok Build, Antigravity, GitHub Copilot, Goose) and `strip_code_fence`.
- **`pkg/acp/stdio` (`namespace acp.stdio`)** — native stdio transport:
  - Cross-platform executable discovery (`resolve_executable`, `detect_presets`).
  - Linear `Connection` owning `std.sys.IoChild` (direct non-blocking I/O on POSIX; `std.tasks.Tasks` cancel-scoped `CancelIoEx`-bounded writes on Windows) with automatic per-connection generation IDs, `CancelToken`, `spawn`, `connect`, `step`, `step_with_cancel`, `initialize`, `new_session`, `load_session`, linear `LoadTurn` (`begin_load_session`/`next_load_event`/`end_load_session`), linear `PromptTurn` (`begin_prompt`/`next_prompt_event`/`end_prompt`), `prompt_collect`, `start_*`, `cancel`, `cancel_and_wait`, `select_permission`, `cancel_permission`, `cancel_all_permissions`, `reply_*`, and `close` (killing and reaping retired adapters before closing stdin, then aborting the process group / Windows Job object).
  - One-shot `propose`, `propose_cancellable`, and `propose_json` helpers for isolated, zero-MCP, auto-cancelling multimodal proposal turns with end-to-end deadlines.
  - `AgentRunner` for running `acp.Agent` over `std.sys.Stdio` (strict `\n`-delimited NDJSON framing).
- **`pkg/web/acp` (`namespace web.acp`, `caps: []`)** — `blood-web` UI/wire adapter:
  - `std.Storable` (`@derive(web.Wire, std.Json)`) `SessionView`, `DirectorStatus`, `ChatEntry`, `ToolActivity`, `PendingPermission`, and `UiEvent` types plus `ui_event_from_acp`, `encode_spinal_status_json`, and `encode_spinal_chat_payload_json` for streaming `acp.Event` updates to web islands over SSE/WebSocket.
- **Idiomatic Blood & Testing**:
  - Uses narrowed Blood failure sets (`InvalidConfig`, `InvalidState`, `UnsupportedCapability`, `TooManyPending`, `EncodeError`, `DecodeError`, `MissingExecutable`, `Timeout`, `Cancelled`, `Closed`, `ProtocolError`, `ReplyTooLarge`, `RpcFailure`), columnar `std.Map` pending tables with `keys_view`/`values_view`, and `std.tasks.CancelSource`.
  - Native `std.Tape` property/fuzz tests in `pkg/acp/acp_tape_tests.blood` (`blood test --engine native pkg/acp/ pkg/acp/stdio/ pkg/web/acp/`).
  - Model-based testing with [`anomalyco/tear`](https://github.com/anomalyco/tear) in `test/tear/acp_protocol.tear.ts` driving the compiled Blood `pkg/acp/tear_driver` binary (`cd test/tear && bun run build:driver && bun run test:tear`).
