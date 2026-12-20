// @vitest-environment node
/**
 * One mark for an update (#8256). An update offered or waiting for a step is
 * the amber notice dot everywhere (docs/copy-style.md "Needs attention"): a
 * plugin row with an update and a remote agent's header with an update
 * available or waiting draw the one `updateMark()`, never the warning
 * triangle, which stays for what wants a look (an unverified install). An
 * agent that needs an update before it works ("Update required") is a
 * failure: red on its row as on its version badge.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isValidElement, type ReactElement } from "react";
import { StatusDot } from "@/components/ui/StatusDot";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { agentRowPresentation } from "./AgentNode/agentRowPresentation";
import { agentHeaderMarkState, type AgentHeaderMarkInput } from "./AgentNode/AgentHeaderMark";
import { updateMark } from "./wordMark";

const SRC = fileURLToPath(new URL("../..", import.meta.url));

/** Production `.tsx` files under app/src, relative to it. */
function productionSources(dir = SRC): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "test" || name === "node_modules") continue;
      out.push(...productionSources(full));
    } else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) {
      out.push(path.relative(SRC, full));
    }
  }
  return out;
}

/** Every `<TreeRowMark …>…</TreeRowMark>` element's source, up to its close. */
function markBodies(text: string): string[] {
  const found: string[] = [];
  const open = /<TreeRowMark\b/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(text))) {
    const close = text.indexOf("</TreeRowMark>", match.index);
    const next = text.indexOf("<TreeRowMark", match.index + 1);
    const end = [close, next].filter((i) => i !== -1);
    found.push(text.slice(match.index, end.length ? Math.min(...end) : text.length));
  }
  return found;
}

const read = (...parts: string[]) => readFileSync(path.join(SRC, ...parts), "utf8");

/** The mark of a connected agent with the given version facts. */
function connectedMark(input: Partial<Omit<AgentHeaderMarkInput, "view">>) {
  return agentHeaderMarkState({
    view: {
      isConnected: true,
      rowPresentation: agentRowPresentation("connected", false),
      setupElapsed: null,
    },
    unverified: false,
    updateState: "up-to-date",
    stagedUpdate: null,
    ...input,
  });
}

describe("one mark for an update (#8256)", () => {
  it("is the amber notice dot, never the warning glyph", () => {
    const mark = updateMark("Update available");
    expect(mark.text).toBe("Update available");
    const dot = mark.children as ReactElement<{ tone: string }>;
    expect(isValidElement(dot)).toBe(true);
    expect(dot.type).toBe(StatusDot);
    expect(dot.props.tone).toBe("notice");
    expect(dot.type).not.toBe(MEANING_ICONS.warning);
  });

  it("is what a plugin row and an agent header draw for an update", () => {
    expect(read("components", "Plugins", "PluginRow.tsx")).toMatch(/\{\.\.\.updateMark\(/);
    const agent = read("components", "Sidebar", "AgentNode", "AgentHeaderMark.tsx");
    expect(agent).toMatch(/case "update":[\s\S]*?\{\.\.\.updateMark\(state\.text\)\}/);
  });

  it("is drawn by no row mark of its own", () => {
    const offenders = productionSources().flatMap((file) =>
      markBodies(readFileSync(path.join(SRC, file), "utf8"))
        .filter((body) => /<StatusDot\b[^>]*tone="notice"/.test(body))
        .map(() => file)
    );
    expect(offenders).toEqual([]);
  });

  it("marks an agent's offered or waiting update with the update dot", () => {
    expect(connectedMark({ updateState: "update-available" })).toEqual({
      kind: "update",
      text: "Update available",
    });
    expect(connectedMark({ stagedUpdate: "Update waits for 3 sessions to close" })).toEqual({
      kind: "update",
      text: "Update waits for 3 sessions to close",
    });
    expect(connectedMark({}).kind).toBe("connected");
  });

  it("keeps the warning triangle for an unverified install, the update line after it", () => {
    const mark = connectedMark({ unverified: true, updateState: "update-available" });
    expect(mark.kind).toBe("warning");
    expect(mark.text).toMatch(/^Unverified: .* · Update available$/);
  });

  it('says "Update required" as a failure, as the version badge does', () => {
    const mark = connectedMark({ updateState: "incompatible", unverified: true });
    expect(mark.kind).toBe("required");
    expect(mark.text).toMatch(/^Update required: /);
    // It names the next step too (#8268).
    expect(mark.text).toContain("Update the agent to use it");
    const header = read("components", "Sidebar", "AgentNode", "AgentHeaderMark.tsx");
    expect(header).toMatch(
      /case "failed":\s*case "required":\s*return <TreeRowMark \{\.\.\.failureMark\(/
    );
    const badge = read("components", "AgentVersionBadge", "AgentVersionBadge.tsx");
    expect(badge).toMatch(
      /incompatible: \{\s*Icon: MEANING_ICONS\.failure,\s*label: "Update required"/
    );
  });
});
