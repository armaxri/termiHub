import { requestAppQuit } from "@/services/api";
import { errorMessage } from "@/utils/errorMessage";
import { frontendError } from "@/utils/frontendLog";

/**
 * Quit termiHub (#7187): ask the backend for the same explicit quit as macOS
 * Cmd+Q (#4296), so every open window answers one "Quit termiHub?" decision
 * instead of the user closing each window in turn.
 */
export function quitApp(): void {
  requestAppQuit().catch((err) => {
    frontendError("quit", `Quit termiHub failed: ${errorMessage(err)}`);
  });
}
