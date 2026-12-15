/**
 * What the connection editor asks the backend while it opens, saves and
 * connects (#6151), for tests on the typed fake backend (`fakeBackend`):
 * spread it under a test's own handlers.
 */
import { currentSettingsView } from "@/store/settingsBridge";
import type { CommandHandlers } from "@/test/fakeBackend";

export const CONNECTION_EDITOR_MOUNT: CommandHandlers = {
  // Opening: which secrets a connection keeps, and the container runtimes.
  list_stored_field_secret_keys: () => null,
  // Which of its own password / passphrase are saved, by name only (#6965).
  list_stored_connection_secrets: () => null,
  list_named_credentials: () => [],
  // Whether a saved password exists, with the store unlocked: none.
  resolve_credential: () => null,
  check_docker_available: () => false,
  check_podman_available: () => false,
  // Saving: the connection (its persisted id back) and the settings
  // (last-used type, folders open).
  save_connection: ({ connection }) => connection.id,
  save_settings: () => undefined,
  // A save confirms what the connection runs, added onto the saved settings
  // (#7146): here the saved settings are what the window shows.
  get_settings: () => structuredClone(currentSettingsView()),
  // Connecting records the session in Recent sessions.
  record_session: () => [],
};
