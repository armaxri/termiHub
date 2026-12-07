/**
 * The built-in connection types as `get_connection_types` sends them, for the
 * per-type connection editor captures (#6648).
 *
 * `builtinConnectionTypes.json` is the core registry's own output: every
 * backend's `ConnectionTypeInfo` (`register_core_backends` plus the desktop's
 * FTP, VNC and RDP registrations) serialised with serde, so the editor renders
 * the real schemas rather than hand-typed guesses. Two edits: the local shell
 * is left out (its shell list is the generating machine's), and WSL, which
 * only registers on Windows, is transcribed from `core/src/backends/wsl.rs`
 * with two fixed distributions. Regenerate it when a backend's schema changes.
 */

import types from "./builtinConnectionTypes.json";

export { TEST_HOSTS } from "./editorTypeIds";

export const BUILTIN_CONNECTION_TYPES = types;
