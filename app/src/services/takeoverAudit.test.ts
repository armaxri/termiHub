import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, dirname, relative, sep } from "path";
import { fileURLToPath } from "url";

/**
 * Takeover audit (#3395 single-attach — maintainer decision
 * 2026-09-26): taking over another desktop's session must always be explicit.
 * The frontend may reach the backend's takeover attach only through the two
 * explicit, user-initiated actions — the evicted tab's **Reclaim** button and
 * the **confirmed** "Take over" in Running Sessions — plus the **confirmed**
 * stops of a session another desktop holds (Running Sessions' Stop and Stop
 * all, #7124, and the update strip's "Stop sessions and update now", #7883),
 * which take it over only to end it. Every implicit path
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

  it("calls the Take over API only from confirmed actions", () => {
    expect(filesMatching(/takeOverAgentSession\s*\(/)).toEqual([
      "components/Sidebar/AgentRunningSessionsDialog.tsx",
      "components/Sidebar/agentSessionStop.ts",
      "services/api.ts",
    ]);
    const read = (path: string): string => readFileSync(join(SRC_DIR, path), "utf8");
    // The body of `const <name>` (or `export async function <name>`) in `source`,
    // up to the next declaration at the same indent.
    const handler = (source: string, name: string, next = "\n  const "): string => {
      const start = source.indexOf(`const ${name} `);
      expect(start).toBeGreaterThan(0);
      const end = source.indexOf(next, start + 1);
      return source.slice(start, end === -1 ? undefined : end);
    };
    const fn = (source: string, name: string): string => {
      const start = source.indexOf(`export async function ${name}(`);
      expect(start).toBeGreaterThan(0);
      const end = source.indexOf("\n}\n", start);
      expect(end).toBeGreaterThan(start);
      return source.slice(start, end + 2);
    };
    const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;
    const calls = /takeOverAgentSession\(/g;
    const ends = /\bendListedAgentSession\b/g;

    // Running sessions…: one call, the confirmed "Take over".
    const dialog = read("components/Sidebar/AgentRunningSessionsDialog.tsx");
    expect(count(dialog, calls)).toBe(1);
    expect(count(handler(dialog, "handleConfirmTakeOver"), calls)).toBe(1);

    // The shared stop (#7124, #7883): one call, only for a session another
    // desktop holds — its takeover lets this desktop end it. No other function
    // in the module takes over.
    const stop = read("components/Sidebar/agentSessionStop.ts");
    expect(count(stop, calls)).toBe(1);
    const endListed = fn(stop, "endListedAgentSession");
    expect(count(endListed, calls)).toBe(1);
    expect(endListed).toMatch(/if \(session\.holder === "other"\) await takeOverAgentSession\(/);

    // `endListedAgentSession` is reached only from confirmed stops.
    expect(filesMatching(/\bendListedAgentSession\s*\(/)).toEqual([
      "components/AgentUpdateBanner/useStopSessionsAndUpdate.tsx",
      "components/Sidebar/AgentRunningSessionsDialog.tsx",
      "components/Sidebar/agentSessionStop.ts",
    ]);
    // Only its own definition in the module.
    expect(count(stop, /\bendListedAgentSession\(/g)).toBe(1);

    // Running sessions…: the confirmed stop dialogs ("Stopping it ends it there
    // too" / "… ends there too"). `endListedAgentSession` is imported and used
    // only by `endSession`; `endSession` only by `stopOne` and
    // `handleConfirmStopAll`; `stopOne` only by the confirm handler (and its
    // own retry); both handlers only as an `onConfirm`.
    expect(count(dialog, ends)).toBe(2);
    expect(count(handler(dialog, "endSession"), ends)).toBe(1);
    expect(count(dialog, /\bendSession\b/g)).toBe(3);
    expect(count(handler(dialog, "stopOne"), /\bendSession\(/g)).toBe(1);
    expect(count(handler(dialog, "handleConfirmStopAll"), /\bendSession\b/g)).toBe(1);
    expect(count(dialog, /\bstopOne\(/g)).toBe(2);
    expect(count(handler(dialog, "handleConfirmStop"), /\bstopOne\(/g)).toBe(1);
    expect(count(dialog, /\bhandleConfirmStop\b(?!All)/g)).toBe(3);
    expect(count(dialog, /onConfirm=\{handleConfirmStop\}/g)).toBe(2);
    expect(count(dialog, /\bhandleConfirmStopAll\b/g)).toBe(2);
    expect(dialog).toContain("onConfirm={handleConfirmStopAll}");

    // The update strip (#7883): only the "Stop sessions and update now"
    // confirm's handler, used only as that dialog's `onConfirm`.
    const banner = read("components/AgentUpdateBanner/useStopSessionsAndUpdate.tsx");
    expect(count(banner, ends)).toBe(2);
    expect(count(handler(banner, "confirm"), ends)).toBe(1);
    // Every code reference to `confirm` (comments, strings and test ids aside):
    // its declaration and that `onConfirm`.
    const bannerCode = banner.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(count(bannerCode, /(?<![\w.$"'`-])confirm(?![\w.$"'`-])/g)).toBe(2);
    expect(count(banner, /onConfirm=\{confirm\}/g)).toBe(1);
  });

  it("calls Reclaim only from the store action behind the evicted overlay's button", () => {
    expect(filesMatching(/apiReclaimSession\s*\(/)).toEqual(["store/appStore.ts"]);
    expect(filesMatching(/\breclaimSession\s*\(/)).toEqual([
      "components/Terminal/TerminalEvictedOverlay.tsx",
      "services/api.ts",
      // A refused run's toast offers the overlay's Reclaim (#9029): the same
      // store action and the same wipe, called only when the user presses it.
      "store/slices/runRefusal.ts",
    ]);
  });

  it("reaches Reclaim from a refused run only through its toast button (#9029)", () => {
    const refusal = readFileSync(join(SRC_DIR, "store/slices/runRefusal.ts"), "utf8");
    const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length;
    // `reclaimTab` is declared once and called once, from the button's onClick.
    expect(count(refusal, /\breclaimTab\s*\(/g)).toBe(2);
    expect(refusal).toMatch(
      /onClick: \(\) => \{\s*show\?\.\(\);\s*void reclaimTab\(get, block\.tabId\);/
    );
  });
});
