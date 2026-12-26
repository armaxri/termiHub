/**
 * The built-in connection types as `get_connection_types` sends them, for the
 * per-type connection editor captures (#6648).
 *
 * `builtinConnectionTypes.json` is generated from the desktop registry: every
 * shipped backend's `ConnectionTypeInfo` serialised with serde, so the editor
 * renders the real schemas rather than hand-typed guesses. The local shell gets
 * a fixed shell list and WSL (which registers only on Windows) fixed
 * distributions, so every platform generates the same file. It is written by
 * `cargo test -p termihub --lib ipc_wire_fixtures`
 * (`app/src-tauri/src/ipc_wire_fixtures/connection_types.rs`), and the
 * `code-quality` CI job fails when the committed copy is stale (#6663).
 */

import types from "./builtinConnectionTypes.json";

export { TEST_HOSTS, TEST_SERIAL_PORTS } from "./editorTypeIds";

export const BUILTIN_CONNECTION_TYPES = types;
