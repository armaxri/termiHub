import { errorMessage } from "@/utils/errorMessage";
import { getBasename } from "@/utils/paths";

/** The inventory files "Onboard from a file…" accepts (#6813). */
export const INVENTORY_FORMAT_HINT =
  "Use a CSV with a header row naming host, label, port and user (in any order), the same four columns without a header, or one host per line. Example: host,label,port,user then web1.example.com,Web 1,22,deploy.";

/**
 * Why a picked import file could not be read, naming the file and the
 * backend's reason (#6813): "Could not read hosts.csv: line 4: …".
 */
export function readFailureText(path: string, err: unknown): string {
  const reason = errorMessage(err).trim();
  const name = getBasename(path) || "the file";
  return reason ? `Could not read ${name}: ${reason}` : `Could not read ${name}.`;
}

/** An inventory file with no host in it, and what one should look like. */
export function noHostsText(path: string): string {
  const name = getBasename(path) || "that file";
  return `No hosts found in ${name}. ${INVENTORY_FORMAT_HINT}`;
}
