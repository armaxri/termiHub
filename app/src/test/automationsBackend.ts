/**
 * What loading the automation list asks the backend (#7907), for tests on the
 * typed fake backend (`fakeBackend`): spread it under a test's own handlers
 * when the code under test reloads automations (`loadAutomations`), which
 * fetches the automations and their folders together.
 */
import type { CommandHandlers } from "@/test/fakeBackend";

export const AUTOMATIONS_LOAD: CommandHandlers = {
  list_automations: () => [],
  list_automation_folders: () => [],
};
