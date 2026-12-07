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
  onSiblingTailRoom: () => {},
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
});
