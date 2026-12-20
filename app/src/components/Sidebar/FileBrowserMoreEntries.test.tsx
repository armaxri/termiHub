import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { resolveUiLocale } from "@/utils/locale";
import type { SessionListingMore } from "@/store/slices/fileBrowsersSlice";
import { FileBrowserMoreEntries, type FileBrowserListingCounts } from "./FileBrowserMoreEntries";

function more(overrides: Partial<SessionListingMore> = {}): SessionListingMore {
  return {
    sessionId: "s1",
    path: "/huge",
    nextCursor: "50000",
    loading: false,
    error: null,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

function counts(overrides: Partial<FileBrowserListingCounts> = {}): FileBrowserListingCounts {
  return { loaded: 50000, hidden: 0, filterQuery: "", matches: 50000, ...overrides };
}

function render(path: string, loaded: number, extra: Partial<FileBrowserListingCounts> = {}): void {
  act(() =>
    root.render(<FileBrowserMoreEntries path={path} counts={counts({ loaded, ...extra })} />)
  );
}

const n = (value: number) => value.toLocaleString(resolveUiLocale());
const PARTIAL = "Sort and filter cover only the loaded entries.";

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("FileBrowserMoreEntries (#7747, #7822)", () => {
  const loadMoreSession = vi.fn(() => Promise.resolve());

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    loadMoreSession.mockClear();
    useAppStore.setState({
      sessionFileBrowserId: "s1",
      sessionListingMore: more(),
      loadMoreSession,
    });
  });

  it("says only the first entries are loaded, that order is partial, and loads more", () => {
    render("/huge", 50000);
    const text = byTestId("file-browser-more-text");
    expect(text?.textContent).toBe(
      `Loaded the first ${n(50000)} entries. More are available. ${PARTIAL}`
    );
    expect(text?.getAttribute("role")).toBe("status");
    expect(byTestId("file-browser-load-more")?.querySelector(".lucide-list-plus")).not.toBeNull();
    act(() => byTestId("file-browser-load-more")?.click());
    expect(loadMoreSession).toHaveBeenCalledTimes(1);
  });

  it("disables the button while the next page loads", () => {
    useAppStore.setState({ sessionListingMore: more({ loading: true }) });
    render("/huge", 50000);
    const button = byTestId("file-browser-load-more") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("Loading…");
  });

  it("counts the hidden entries among the loaded ones", () => {
    render("/huge", 50000, { hidden: 1300, matches: 48700 });
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `Loaded the first ${n(50000)} entries (${n(1300)} hidden). More are available. ${PARTIAL}`
    );
  });

  it("counts the filter's matches within the loaded entries", () => {
    render("/huge", 50000, { filterQuery: "log", matches: 12 });
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `12 matches in the first ${n(50000)} entries. More are available. ${PARTIAL}`
    );
    render("/huge", 50000, { filterQuery: "app.log", matches: 1 });
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `1 match in the first ${n(50000)} entries. More are available. ${PARTIAL}`
    );
  });

  it("shows a failed page as an error alert with a Retry", () => {
    useAppStore.setState({ sessionListingMore: more({ error: "Couldn't open this folder." }) });
    render("/huge", 50000);
    const text = byTestId("file-browser-more-text");
    expect(text?.textContent).toBe("Couldn't open this folder.");
    expect(text?.getAttribute("role")).toBe("alert");
    expect(text?.getAttribute("data-kind")).toBe("error");
    expect(text?.querySelector("svg")).not.toBeNull();
    expect(byTestId("file-browser-more")?.getAttribute("data-state")).toBe("error");
    const retry = byTestId("file-browser-load-more");
    expect(retry?.textContent).toContain("Retry");
    // Retry draws the app's retry glyph, not "Load more"'s (#8319).
    expect(retry?.querySelector(".lucide-refresh-cw")).not.toBeNull();
    expect(retry?.querySelector(".lucide-list-plus")).toBeNull();
    act(() => retry?.click());
    expect(loadMoreSession).toHaveBeenCalledTimes(1);
  });

  it("renders nothing for the whole folder, another folder or another session", () => {
    useAppStore.setState({ sessionListingMore: null });
    render("/huge", 3);
    expect(byTestId("file-browser-more")).toBeNull();

    act(() => useAppStore.setState({ sessionListingMore: more() }));
    render("/elsewhere", 3);
    expect(byTestId("file-browser-more")).toBeNull();

    act(() => useAppStore.setState({ sessionFileBrowserId: "s2" }));
    render("/huge", 3);
    expect(byTestId("file-browser-more")).toBeNull();
  });
});
