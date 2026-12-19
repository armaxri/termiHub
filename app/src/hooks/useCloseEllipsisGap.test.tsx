/**
 * #6405: every middle-truncated label closes the gap after its "…" through the
 * one shared helper, so the tail is handed to it on mount and whenever the
 * label changes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { MiddleEllipsis } from "@/components/ServiceListItem/MiddleEllipsis";
import { TruncatedText } from "@/components/ui/TruncatedText";

const closed = vi.hoisted(() => [] as HTMLElement[]);
vi.mock("@/utils/ellipsisGap", () => ({
  closeEllipsisGaps: (tails: HTMLElement[]) => closed.push(...tails),
  onTailRoom: () => {},
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  closed.length = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useCloseEllipsisGap (#6405)", () => {
  it("closes the gap before a MiddleEllipsis tail, again when the text changes", async () => {
    // Measured before paint, with every label mounted in the same task (#6584).
    await act(async () =>
      root.render(<MiddleEllipsis text="Edge gateway in the Frankfurt datacenter rack" />)
    );
    const tail = container.querySelector<HTMLElement>(".middle-ellipsis__tail");
    expect(closed).toContain(tail);
    closed.length = 0;
    await act(async () =>
      root.render(<MiddleEllipsis text="Edge gateway in the Hamburg datacenter rack" />)
    );
    expect(closed).toContain(container.querySelector(".middle-ellipsis__tail"));
  });

  it("closes the gap before a TruncatedText keepEnd tail", async () => {
    await act(async () =>
      root.render(<TruncatedText keepEnd={8}>History macro be18cb12</TruncatedText>)
    );
    expect(closed).toContain(container.querySelector(".ui-truncate__tail"));
  });

  it("cuts a name again when its row's class changes (selected), not only when a box resizes", async () => {
    // A selected row shows its actions at rest and its name gives up their
    // slot inside the label (an empty trailing flex item), which resizes no
    // box the cut follows: the cut must hear the class change itself, or the
    // head keeps a cut too wide for its room (a gap after "…", run 50443824971).
    await act(async () =>
      root.render(
        <span className="row" data-testid="row">
          <TruncatedText keepEnd={8}>
            SOCKS proxy through the build box for the staging network
          </TruncatedText>
        </span>
      )
    );
    const tail = container.querySelector<HTMLElement>(".ui-truncate__tail");
    const row = tail?.parentElement?.parentElement as HTMLElement;
    closed.length = 0;
    await act(async () => {
      row.className = "row ui-row--selected";
    });
    await vi.waitFor(() => expect(closed).toContain(tail));
    closed.length = 0;
    await act(async () => {
      row.className = "row";
    });
    await vi.waitFor(() => expect(closed).toContain(tail));
  });
  it("hears the class of the row around a name wrapped in a tooltip trigger", async () => {
    // A service or workspace row wraps its name in the row tooltip's trigger
    // (#8147): the label's parent is that span, whose class never changes. The
    // shared row (`ui-row`) carries the selection, so the cut hears it there
    // (run 50455569215: a selected tunnel row kept a gap after its "…").
    await act(async () =>
      root.render(
        <div className="ui-row">
          <span className="connection-tree__label-tip">
            <TruncatedText keepEnd={8}>
              SOCKS proxy through the build box for the staging network
            </TruncatedText>
          </span>
        </div>
      )
    );
    const tail = container.querySelector<HTMLElement>(".ui-truncate__tail");
    const row = container.querySelector<HTMLElement>(".ui-row") as HTMLElement;
    await vi.waitFor(() => expect(closed).toContain(tail));
    closed.length = 0;
    await act(async () => {
      row.className = "ui-row ui-row--selected";
    });
    await vi.waitFor(() => expect(closed).toContain(tail));
  });
});
