/**
 * Back / Forward of the sidebar file browser (#7101): user moves record the
 * folder left behind; the terminal-follow (OSC 7), which moves the store
 * directly, records nothing; each browsed session keeps its own history.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const local = vi.hoisted(() => ({ navigateTo: vi.fn(), navigateUp: vi.fn() }));
const session = vi.hoisted(() => ({ navigateTo: vi.fn(), navigateUp: vi.fn() }));
vi.mock("./useLocalFileSystem", () => ({
  useLocalFileSystem: () => ({ ...local, isConnected: true }),
}));
vi.mock("./useSessionFileSystem", () => ({
  useSessionFileSystem: () => ({ ...session, isConnected: true }),
}));

import { useAppStore } from "@/store/appStore";
import { seedFileBrowsers, setupFileBrowsersRegion } from "@/test/fileBrowsersRegionTestHarness";
import { resetSidebarNavHistories } from "./sidebarNavHistory";
import { useFileBrowser } from "./useFileBrowser";

setupFileBrowsersRegion();

let container: HTMLDivElement;
let root: Root;
let browser: ReturnType<typeof useFileBrowser>;

function Harness() {
  browser = useFileBrowser();
  return null;
}

function render() {
  act(() => root.render(createElement(Harness)));
}

/** The listing settles on `path` (the store moved, whoever asked). */
function showLocal(path: string) {
  act(() => seedFileBrowsers({ mode: "local", local: { path } }));
  render();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetSidebarNavHistories();
  useAppStore.setState(useAppStore.getInitialState());
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useFileBrowser history (#7101)", () => {
  it("goes back to the folder left by a jump (path bar, breadcrumb, row)", () => {
    showLocal("/srv/app/config");
    expect(browser.history.backTarget).toBeNull();
    act(() => browser.navigateTo("/var/log"));
    expect(local.navigateTo).toHaveBeenLastCalledWith("/var/log");
    showLocal("/var/log");
    expect(browser.history.backTarget).toBe("/srv/app/config");

    act(() => browser.history.goBack());
    expect(local.navigateTo).toHaveBeenLastCalledWith("/srv/app/config");
    showLocal("/srv/app/config");
    expect(browser.history.backTarget).toBeNull();
    expect(browser.history.forwardTarget).toBe("/var/log");

    act(() => browser.history.goForward());
    expect(local.navigateTo).toHaveBeenLastCalledWith("/var/log");
  });

  it("records Up", () => {
    showLocal("/srv/app");
    act(() => browser.navigateUp());
    expect(local.navigateUp).toHaveBeenCalledTimes(1);
    showLocal("/srv");
    expect(browser.history.backTarget).toBe("/srv/app");
  });

  it("does not record Up at a root", () => {
    showLocal("/");
    act(() => browser.navigateUp());
    expect(browser.history.backTarget).toBeNull();
  });

  it("does not record the terminal-follow: Back returns where the user went", () => {
    showLocal("/home/me");
    act(() => browser.navigateTo("/etc"));
    showLocal("/etc");
    // The shell cd'd; the browser follows through the store (no navigateTo).
    showLocal("/tmp/build");
    expect(browser.history.backTarget).toBe("/home/me");
    act(() => browser.history.goBack());
    expect(local.navigateTo).toHaveBeenLastCalledWith("/home/me");
  });

  it("remembers the folder before 'Show the terminal's folder here'", () => {
    showLocal("/home/me");
    act(() => browser.history.rememberCurrentFolder());
    showLocal("/tmp/build");
    expect(browser.history.backTarget).toBe("/home/me");
  });

  it("keeps one history per browsed session", () => {
    showLocal("/a");
    act(() => browser.navigateTo("/b"));
    showLocal("/b");
    expect(browser.history.backTarget).toBe("/a");

    act(() => {
      useAppStore.setState({ sessionFileBrowserId: "s1" });
      seedFileBrowsers({ mode: "session", session: { path: "/remote" } });
    });
    render();
    expect(browser.history.backTarget).toBeNull();
    act(() => browser.navigateTo("/remote/logs"));
    expect(session.navigateTo).toHaveBeenLastCalledWith("/remote/logs");

    // Back on the local terminal: its own history is still there.
    showLocal("/b");
    expect(browser.history.backTarget).toBe("/a");
  });
});
