import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useAppStore } from "@/store/appStore";
import { resolveUiLocale } from "@/utils/locale";
import type { SessionListingMore } from "@/store/slices/fileBrowsersSlice";
import { FileBrowserMoreEntries } from "./FileBrowserMoreEntries";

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

function render(path: string, shownCount: number): void {
  act(() => root.render(<FileBrowserMoreEntries path={path} shownCount={shownCount} />));
}

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe("FileBrowserMoreEntries (#7747)", () => {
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

  it("says only the first entries are shown and loads more on click", () => {
    render("/huge", 50000);
    expect(byTestId("file-browser-more-text")?.textContent).toBe(
      `Showing the first ${(50000).toLocaleString(resolveUiLocale())} entries. More are available.`
    );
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

  it("shows a failed page's error with a Retry", () => {
    useAppStore.setState({ sessionListingMore: more({ error: "Couldn't open this folder." }) });
    render("/huge", 50000);
    expect(byTestId("file-browser-more-text")?.textContent).toBe("Couldn't open this folder.");
    expect(byTestId("file-browser-load-more")?.textContent).toContain("Retry");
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
