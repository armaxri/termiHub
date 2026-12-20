/**
 * Warns about allowlist entries no test used (#4712), see staleAllowlist.ts.
 * One shard of a sharded CI run holds only part of the usage records, so this
 * stays silent there; the merge job's mergeSummary.ts reports instead (#8250).
 */

import { reportStaleAllowlist } from "./staleAllowlist";

export default function globalTeardown(): void {
  reportStaleAllowlist();
}
