import { getBasename } from "@/utils/paths";

/** The inventory files "Onboard from a file…" accepts (#6813). */
export const INVENTORY_FORMAT_HINT =
  "Use a CSV with a header row naming host, label, port and user (in any order), the same four columns without a header, or one host per line. Example: host,label,port,user then web1.example.com,Web 1,22,deploy.";

/**
 * The failure toast title for a picked import file that could not be read,
 * naming the file (#6813, #6972): "Couldn't read hosts.csv". The backend's
 * reason goes in the toast's description (`toast.failure`'s `reason`).
 */
export function readFailureTitle(path: string | null): string {
  const name = (path && getBasename(path)) || "the file";
  return `Couldn't read ${name}`;
}

/** An inventory file with no host in it, and what one should look like. */
export function noHostsText(path: string): string {
  const name = getBasename(path) || "that file";
  return `No hosts found in ${name}. ${INVENTORY_FORMAT_HINT}`;
}
