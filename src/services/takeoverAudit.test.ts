import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * Takeover audit (#3395, SM-003 single-attach — maintainer decision
 * 2026-09-26): taking over another desktop's session must always be explicit.
 * The frontend may reach the backend's takeover attach only through the two
 * explicit, user-initiated actions — the evicted tab's **Reclaim** button and
 * the **confirmed** "Take over" in Running Sessions — plus the **confirmed**
 * Stop of a session another desktop holds there (#7124), which takes it over
 * only to end it. Every implicit path
 * (re-open, restore, reconnect) uses a plain attach.
 */

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Every non-test `.ts`/`.tsx` source file under `dir`. */
function productionSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...productionSources(full));
    } else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Source-relative (posix) paths of the files whose content matches `pattern`. */
function filesMatching(pattern: RegExp): string[] {
  return productionSources(SRC_DIR)
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC_DIR, file).split(sep).join("/"))
    .sort();
}

describe("takeover attach is only reachable from explicit user actions (#3395)", () => {
  it("invokes the takeover commands only from the API layer", () => {
    expect(filesMatching(/["'](reclaim_session|take_over_agent_session)["']/)).toEqual([
      "services/api.ts",
    ]);
  });

  it("never sends a takeover flag directly", () => {
    expect(filesMatching(/takeover\s*:\s*true/)).toEqual([]);
  });

  it("calls the Take over API only from the confirmed Running Sessions action", () => {
    expect(filesMatching(/takeOverAgentSession\s*\(/)).toEqual([
      "components/Sidebar/AgentRunningSessionsDialog.tsx",
      "services/api.ts",
    ]);
    const dialog = readFileSync(
      join(SRC_DIR, "components/Sidebar/AgentRunningSessionsDialog.tsx"),
      "utf8"
    );
    // The handler body from `const <name>` up to the next `const ` declaration.
    const handler = (name: string): string => {
      const start = dialog.indexOf(`const ${name} `);
      expect(start).toBeGreaterThan(0);
      const end = dialog.indexOf("\n  const ", start + 1);
      return dialog.slice(start, end);
    };
    const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;
    const calls = /takeOverAgentSession\(/g;

    // Exactly two calls: the confirmed "Take over", and the stop of a session
    // another desktop holds (#7124) — its takeover lets this desktop end it.
    expect(count(dialog, calls)).toBe(2);
    expect(count(handler("handleConfirmTakeOver"), calls)).toBe(1);
    expect(count(handler("endSession"), calls)).toBe(1);
    expect(handler("endSession")).toMatch(
      /if \(session\.holder === "other"\) await takeOverAgentSession\(/
    );

    // That stop runs only from the confirmed stop dialogs ("Stopping it ends
    // it there too" / "… ends there too"): `endSession` is used only by
    // `stopOne` and `handleConfirmStopAll`; `stopOne` only by the confirm
    // handler (and its own retry); both handlers only as an `onConfirm`.
    expect(count(dialog, /\bendSession\b/g)).toBe(3);
    expect(count(handler("stopOne"), /\bendSession\(/g)).toBe(1);
    expect(count(handler("handleConfirmStopAll"), /\bendSession\b/g)).toBe(1);
    expect(count(dialog, /\bstopOne\(/g)).toBe(2);
    expect(count(handler("handleConfirmStop"), /\bstopOne\(/g)).toBe(1);
    expect(count(dialog, /\bhandleConfirmStop\b(?!All)/g)).toBe(3);
    expect(count(dialog, /onConfirm=\{handleConfirmStop\}/g)).toBe(2);
    expect(count(dialog, /\bhandleConfirmStopAll\b/g)).toBe(2);
    expect(dialog).toContain("onConfirm={handleConfirmStopAll}");
  });

  it("calls Reclaim only from the store action behind the evicted overlay's button", () => {
    expect(filesMatching(/apiReclaimSession\s*\(/)).toEqual(["store/appStore.ts"]);
    expect(filesMatching(/\breclaimSession\s*\(/)).toEqual([
      "components/Terminal/TerminalEvictedOverlay.tsx",
      "services/api.ts",
    ]);
  });
});
