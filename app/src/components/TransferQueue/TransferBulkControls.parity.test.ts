/**
 * The Transfers panel footer and Open connections' Transfers section show the
 * same queue, so they render the same bulk controls (#9651): one component,
 * not two copies that drift apart (#9599 gave the panel Pause all / Resume all
 * and left Open connections with only Cancel all).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const here = dirname(fileURLToPath(import.meta.url));
const sourceOf = (file: string) => readFileSync(join(here, file), "utf8");

const SURFACES: [string, string][] = [
  ["the Transfers panel", "TransferQueue.tsx"],
  ["Open connections", join("..", "OpenConnections", "OpenConnectionsModal.tsx")],
];

describe("transfer bulk controls parity (#9651)", () => {
  it.each(SURFACES)("%s renders the shared TransferBulkControls", (_, file) => {
    expect(sourceOf(file)).toMatch(/<TransferBulkControls\b/);
  });

  it.each(SURFACES)("%s draws no bulk button or Cancel all confirm of its own", (_, file) => {
    const source = sourceOf(file);
    expect(source).not.toMatch(/pauseAllTransfers|resumeAllTransfers/);
    expect(source).not.toMatch(/useCancelAllConfirm\(/);
    expect(source).not.toMatch(/killAllLabel="Cancel all"/);
  });
});
