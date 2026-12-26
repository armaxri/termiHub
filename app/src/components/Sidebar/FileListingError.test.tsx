/**
 * A failed listing's recovery controls (#8804): a cause Retry can't fix
 * (no permission, gone) leads with stepping back to the folder still on
 * screen; Retry stays, but as the quieter second button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";

import { FileListingError } from "./FileListingError";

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

function render(props: Partial<React.ComponentProps<typeof FileListingError>> & { error: string }) {
  act(() => {
    root.render(
      <FileListingError
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
        testIdPrefix="err"
        currentFolder="/home/u"
        {...props}
      />
    );
  });
}

const button = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const buttons = () => Array.from(container.querySelectorAll("button"));

describe("FileListingError (#8804)", () => {
  it.each([
    "Couldn't open “secret”: you don't have permission. Permission denied (os error 13)",
    "Couldn't open “gone”: it no longer exists. No such file or directory (os error 2)",
    "Couldn't open “C:”: Access is denied. (os error 5)",
  ])("leads with staying in the shown folder when Retry won't help: %s", (error) => {
    const onDismiss = vi.fn();
    render({ error, onDismiss });

    const stay = button("err-dismiss");
    expect(stay?.textContent).toBe("Stay in “u”");
    expect(stay?.className).toContain("ui-btn--primary");
    // The step back comes first; Retry is still there, as the quieter action.
    expect(buttons()[0]).toBe(stay);
    expect(button("err-retry")?.className).toContain("ui-btn--ghost");

    act(() => stay?.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps Retry first when the cause may pass", () => {
    render({ error: "Couldn't open “srv”: the connection was lost. SFTP not connected" });

    expect(buttons()[0]).toBe(button("err-retry"));
    expect(button("err-retry")?.className).toContain("ui-btn--secondary");
    expect(button("err-dismiss")?.textContent).toBe("Close");
    expect(button("err-dismiss")?.className).toContain("ui-btn--ghost");
  });

  it("says Close when no folder is on screen to stay in", () => {
    render({ error: "Couldn't open “secret”: you don't have permission.", currentFolder: "" });

    expect(button("err-dismiss")?.textContent).toBe("Close");
    expect(button("err-dismiss")?.className).toContain("ui-btn--primary");
  });

  it("makes Retry the only, ghost action when nothing can be dismissed", () => {
    render({ error: "Couldn't open “secret”: you don't have permission.", onDismiss: undefined });

    expect(button("err-dismiss")).toBeNull();
    expect(button("err-retry")).not.toBeNull();
  });
});

describe("FileListingError on a lost connection (#8930)", () => {
  const LOST = "Couldn't open “app”: the connection was lost.";

  it("offers 'Reconnect and retry' in place of Retry when it can reconnect", () => {
    const onReconnect = vi.fn();
    render({ error: LOST, onReconnect });
    expect(button("err-retry")).toBeNull();
    const reconnect = button("err-reconnect")!;
    expect(reconnect.textContent).toBe("Reconnect and retry");
    act(() => reconnect.click());
    expect(onReconnect).toHaveBeenCalledTimes(1);
  });

  it("keeps Retry when there is no session to reconnect", () => {
    render({ error: LOST, onReconnect: null });
    expect(button("err-reconnect")).toBeNull();
    expect(button("err-retry")?.textContent).toBe("Retry");
  });

  it("keeps Retry for another cause", () => {
    render({
      error: "Couldn't open “app”: the server did not answer in time.",
      onReconnect: vi.fn(),
    });
    expect(button("err-reconnect")).toBeNull();
    expect(button("err-retry")).not.toBeNull();
  });
});
