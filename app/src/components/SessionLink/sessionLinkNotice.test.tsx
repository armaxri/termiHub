import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { tooltipOf, withTooltip } from "@/test/tooltip";
import { SessionNewShellButton, SessionReconnectButton } from "./sessionLinkNotice";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function button(testId: string): HTMLButtonElement {
  const btn = container.querySelector<HTMLButtonElement>(`[data-testid='${testId}']`);
  if (!btn) throw new Error(`no ${testId}`);
  return btn;
}

describe("session link buttons: shared tooltip, no native title (#9878)", () => {
  it("shows the new shell's hint in the shared tooltip, also on focus", () => {
    act(() =>
      root.render(
        withTooltip(
          <SessionNewShellButton
            onClick={() => {}}
            tooltip="Start a new shell in the session's tab so you can save"
            testId="new-shell"
          />
        )
      )
    );
    const btn = button("new-shell");
    expect(btn.hasAttribute("title")).toBe(false);
    expect(tooltipOf(btn)).toBe("Start a new shell in the session's tab so you can save");
  });

  it.each([
    ["failed", "Retry the connection so you can save"],
    ["ended", "Reconnect the session so you can save"],
  ] as const)("shows Reconnect's hint in the shared tooltip while %s", (link, hint) => {
    act(() =>
      root.render(
        withTooltip(
          <SessionReconnectButton
            link={link}
            onClick={() => {}}
            purpose="save"
            testId="reconnect"
          />
        )
      )
    );
    const btn = button("reconnect");
    expect(btn.hasAttribute("title")).toBe(false);
    expect(tooltipOf(btn)).toBe(hint);
  });
});
