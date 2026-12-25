/**
 * Transfer-view pane listing (#3558): a refresh while the first
 * listing is still in flight must not strand the pane on an empty path (#4910).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileEntry } from "@/types/connection";

const api = vi.hoisted(() => ({
  getHomeDir: vi.fn(),
  localListDir: vi.fn(),
  sessionListFiles: vi.fn(),
}));
vi.mock("@/services/api", async () => {
  const actual = await vi.importActual<typeof import("@/services/api")>("@/services/api");
  return { ...actual, ...api };
});

import { usePaneListing, type PaneListing } from "./usePaneListing";

const HOME = "/home/testuser";
const ENTRY: FileEntry = {
  name: "pick-me.txt",
  path: `${HOME}/pick-me.txt`,
  isDirectory: false,
  size: 8,
  modified: "",
  permissions: null,
} as FileEntry;

/** A promise the test settles by hand. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let container: HTMLDivElement;
let root: Root;
let listing: PaneListing;

function Probe({ sessionId, initialPath }: { sessionId: string | null; initialPath?: string }) {
  listing = usePaneListing("remote", sessionId, initialPath);
  return null;
}

async function mount(sessionId: string | null, initialPath?: string) {
  await act(async () => {
    root.render(<Probe sessionId={sessionId} initialPath={initialPath} />);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("usePaneListing", () => {
  it("a refresh during the first listing joins it instead of listing an empty path (#4910)", async () => {
    const first = deferred<FileEntry[]>();
    api.sessionListFiles.mockImplementation((_s: string, p: string) =>
      p === HOME ? first.promise : Promise.reject(new Error("readdir failed: No such file"))
    );
    await mount("s2", HOME);
    expect(api.sessionListFiles).toHaveBeenLastCalledWith("s2", HOME);

    // The harness polls refresh faster than a slow first SFTP listing resolves.
    let refreshes: Promise<void>[] = [];
    act(() => {
      refreshes = [listing.refresh(), listing.refresh(), listing.refresh()];
    });
    await act(async () => {
      first.resolve([ENTRY]);
      await Promise.all(refreshes);
    });

    expect(api.sessionListFiles).toHaveBeenCalledTimes(1);
    expect(listing.path).toBe(HOME);
    expect(listing.entries.map((e) => e.name)).toEqual(["pick-me.txt"]);
    expect(listing.error).toBeNull();
  });

  it("retries the requested directory after the first listing failed", async () => {
    api.sessionListFiles.mockRejectedValueOnce(new Error("channel not ready"));
    await mount("s2", HOME);
    expect(listing.error).toBe("Couldn't open “testuser”: channel not ready");
    expect(listing.path).toBe("");

    api.sessionListFiles.mockResolvedValue([ENTRY]);
    await act(async () => {
      await listing.refresh();
    });

    expect(api.sessionListFiles).toHaveBeenLastCalledWith("s2", HOME);
    expect(listing.path).toBe(HOME);
    expect(listing.error).toBeNull();
  });

  it("refreshes the resolved directory, not the requested one", async () => {
    api.sessionListFiles.mockImplementation(async (_s: string, p: string) => {
      if (p === "/nope") throw new Error("readdir failed: No such file");
      return [ENTRY];
    });
    await mount("s2", HOME);
    await act(async () => {
      await listing.navigate("/nope");
    });
    expect(listing.error).toMatch(/No such file/);

    await act(async () => {
      await listing.refresh();
    });

    expect(api.sessionListFiles).toHaveBeenLastCalledWith("s2", HOME);
    expect(listing.path).toBe(HOME);
    expect(listing.error).toBeNull();
  });

  it("never lists an empty path", async () => {
    await mount(null);
    await act(async () => {
      await listing.refresh();
    });
    expect(api.sessionListFiles).not.toHaveBeenCalled();
  });
});

describe("usePaneListing back / forward (#7101)", () => {
  /** A listing of `dir` holding one file, so the resolved path is `dir`. */
  const listOf = async (_s: string, dir: string): Promise<FileEntry[]> => [
    { ...ENTRY, path: `${dir}/f.txt` },
  ];

  async function go(action: () => Promise<void>) {
    await act(async () => {
      await action();
    });
  }

  beforeEach(() => {
    api.sessionListFiles.mockImplementation(listOf);
  });

  it("starts without history: the first listing is not a move", async () => {
    await mount("s1", "/srv/app");
    expect(listing.path).toBe("/srv/app");
    expect(listing.backTarget).toBeNull();
    expect(listing.forwardTarget).toBeNull();
  });

  it("returns to the folder left by a path-bar jump, and Forward undoes it", async () => {
    await mount("s1", "/srv/app/releases/2026.12.1/config");
    await go(() => listing.navigate("/var/log"));
    expect(listing.backTarget).toBe("/srv/app/releases/2026.12.1/config");

    await go(() => listing.back());
    expect(listing.path).toBe("/srv/app/releases/2026.12.1/config");
    expect(listing.backTarget).toBeNull();
    expect(listing.forwardTarget).toBe("/var/log");

    await go(() => listing.forward());
    expect(listing.path).toBe("/var/log");
    expect(listing.forwardTarget).toBeNull();
  });

  it("records Up, and a new move clears Forward", async () => {
    await mount("s1", "/srv/app");
    await go(() => listing.up());
    expect(listing.path).toBe("/srv");
    expect(listing.backTarget).toBe("/srv/app");
    await go(() => listing.back());
    expect(listing.forwardTarget).toBe("/srv");
    await go(() => listing.navigate("/etc"));
    expect(listing.forwardTarget).toBeNull();
    expect(listing.backTarget).toBe("/srv/app");
  });

  it("does not record a refresh", async () => {
    await mount("s1", "/srv/app");
    await go(() => listing.refresh());
    expect(listing.backTarget).toBeNull();
  });

  it("forgets the history when the pane changes session", async () => {
    await mount("s1", "/srv/app");
    await go(() => listing.navigate("/etc"));
    expect(listing.backTarget).toBe("/srv/app");
    await mount("s2", "/srv/app");
    expect(listing.backTarget).toBeNull();
    expect(listing.forwardTarget).toBeNull();
  });

  it("retry lists the folder that failed again; dismissError clears the error (#8389)", async () => {
    const PRIVATE = "/var/www/private";
    let denied = true;
    api.sessionListFiles.mockImplementation((_s: string, p: string) =>
      p === PRIVATE && denied
        ? Promise.reject(new Error("Permission denied (os error 13)"))
        : Promise.resolve([ENTRY])
    );
    await mount("s3", HOME);
    expect(listing.path).toBe(HOME);

    await act(async () => listing.navigate(PRIVATE));
    expect(listing.error).toContain("Permission denied");
    expect(listing.path).toBe(HOME);

    await act(async () => listing.dismissError());
    expect(listing.error).toBeNull();

    await act(async () => listing.navigate(PRIVATE));
    denied = false;
    await act(async () => listing.retry());
    expect(api.sessionListFiles).toHaveBeenLastCalledWith("s3", PRIVATE);
    expect(listing.path).toBe(PRIVATE);
    expect(listing.error).toBeNull();
  });
});
