import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FileEntry } from "@/types/connection";

const ui = vi.hoisted(() => ({ toast: { failure: vi.fn() } }));
vi.mock("@/components/ui", () => ui);

import { RemoteNameGuard } from "./remoteNameGuard";

function named(name: string): FileEntry {
  return { name, path: `/r/${name}`, isDirectory: false, size: 1, modified: "" } as FileEntry;
}

beforeEach(() => vi.clearAllMocks());

/** Skipping and reporting remote names that are not one path component (#7293). */
describe("RemoteNameGuard", () => {
  it("accepts a safe name and records a rejected one", () => {
    const guard = new RemoteNameGuard(false);
    expect(guard.accept(named("ok.txt"))).toBe(true);
    expect(guard.accept(named("../x"))).toBe(false);
    expect(guard.rejected).toEqual([{ path: "/r/../x", name: "../x", problem: "separator" }]);
  });

  it("reports nothing when nothing was skipped", () => {
    new RemoteNameGuard(false).report();
    expect(ui.toast.failure).not.toHaveBeenCalled();
  });

  it("names a single skipped entry with its reason, control characters shown", () => {
    const guard = new RemoteNameGuard(false);
    guard.accept(named("a\nb"));
    guard.report(true);
    expect(ui.toast.failure).toHaveBeenCalledWith({
      title: "Couldn't copy “a\\nb”",
      reason:
        "It was skipped because the name contains a control character, so it could land outside the folder or under another name.",
      next: "The source folder was kept.",
      details: ["/r/a\\nb: the name contains a control character"],
    });
  });

  it("refuses a picked entry with an unsafe name, and passes a safe one", () => {
    const guard = new RemoteNameGuard(true);
    expect(() => guard.require(named("CON"))).toThrow(
      "“CON” can't be copied here because the name is reserved on Windows."
    );
    expect(() => guard.require(named("ok.txt"))).not.toThrow();
  });
});

/** A name the backend flagged as not valid UTF-8 is skipped by its flag (#7735). */
describe("RemoteNameGuard — flagged undecodable names", () => {
  it("rejects a flagged entry even when its lossy name has no U+FFFD", () => {
    const guard = RemoteNameGuard.forLocalSource();
    const flagged = { ...named("cafe.txt"), undecodableName: true };
    expect(guard.accept(flagged)).toBe(false);
    expect(guard.rejected).toEqual([
      { path: "/r/cafe.txt", name: "cafe.txt", problem: "undecodable" },
    ]);
    expect(() => guard.require(flagged)).toThrow(/not valid text/);
  });

  it("still accepts the same name when it is not flagged", () => {
    const guard = RemoteNameGuard.forLocalSource();
    expect(guard.accept(named("cafe.txt"))).toBe(true);
  });
});

/**
 * A name that is not valid UTF-8 crosses between this computer and an agent
 * by its bytes when both hold names as bytes (#7853).
 */
describe("RemoteNameGuard — raw names between this computer and an agent", () => {
  const raw = {
    ...named("caf�.txt"),
    path: "\u0000raw:L3IvY2Fm6S50eHQ",
    rawPath: "L3IvY2Fm6S50eHQ",
    undecodableName: true,
  };
  const setUserAgent = (ua: string) =>
    vi.spyOn(window.navigator, "userAgent", "get").mockReturnValue(ua);

  it("uploads such a name only onto a session that keeps raw names", () => {
    expect(RemoteNameGuard.forLocalSource(true).accept(raw)).toBe(true);
    const lossy = RemoteNameGuard.forLocalSource(false);
    expect(lossy.accept(raw)).toBe(false);
    expect(lossy.rejected[0].problem).toBe("undecodable");
  });

  it("downloads such a name onto Linux by its bytes, and skips it on macOS and Windows", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    expect(RemoteNameGuard.forLocalDestination().accept(raw)).toBe(true);
    expect(() => RemoteNameGuard.forLocalDestination().require(raw)).not.toThrow();
    setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(RemoteNameGuard.forLocalDestination().accept(raw)).toBe(false);
    setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(() => RemoteNameGuard.forLocalDestination().require(raw)).toThrow(
      /can't hold a name that isn't valid text/
    );
    vi.restoreAllMocks();
  });

  it("still skips a flagged name that carries no bytes (FTP, an older agent)", () => {
    setUserAgent("Mozilla/5.0 (X11; Linux x86_64)");
    const flagged = { ...named("caf�.txt"), undecodableName: true };
    expect(RemoteNameGuard.forLocalDestination().accept(flagged)).toBe(false);
    expect(RemoteNameGuard.forLocalSource(true).accept(flagged)).toBe(false);
    vi.restoreAllMocks();
  });
});

/**
 * A name that is not valid UTF-8 copied onto this computer on macOS or
 * Windows (#7868): the refusal blames this computer, not the name's own
 * system, drops the "outside the folder" reason, and points to Download.
 */
describe("RemoteNameGuard — a raw name copied onto this Mac (#7868)", () => {
  const raw = {
    ...named("caf\uFFFD.txt"),
    path: "\u0000raw:L3IvY2Fm6S50eHQ",
    rawPath: "L3IvY2Fm6S50eHQ",
    undecodableName: true,
  };
  const onMac = () =>
    vi
      .spyOn(window.navigator, "userAgent", "get")
      .mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");

  it("says this computer can't hold the name and offers Download or Rename", () => {
    onMac();
    const guard = RemoteNameGuard.forLocalDestination();
    expect(guard.accept(raw)).toBe(false);
    guard.report();
    const shown = ui.toast.failure.mock.calls[0][0];
    expect(shown.title).toBe("Couldn't copy “caf\uFFFD.txt”");
    expect(shown.reason).toContain("This computer can't hold a name that isn't valid text (UTF-8)");
    expect(shown.reason).not.toContain("outside the folder");
    expect(shown.reason).not.toContain("its system");
    expect(shown.next).toContain("Download");
    expect(shown.next).toContain("rename");
    vi.restoreAllMocks();
  });

  it("keeps the source-kept note after the way out", () => {
    onMac();
    const guard = RemoteNameGuard.forLocalDestination();
    guard.accept(raw);
    guard.accept({ ...raw, name: "b\uFFFD", path: "/r/b\uFFFD" });
    guard.report(true);
    const shown = ui.toast.failure.mock.calls[0][0];
    expect(shown.reason).toContain("This computer can't hold names that aren't valid text");
    expect(shown.next).toContain("Download");
    expect(shown.next).toContain("The source folder was kept.");
    vi.restoreAllMocks();
  });

  it("refuses a picked entry with the same reason and way out", () => {
    onMac();
    let message = "";
    try {
      RemoteNameGuard.forLocalDestination().require(raw);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("this computer can't hold a name that isn't valid text (UTF-8)");
    expect(message).toContain("Download");
    expect(message).not.toContain("its system");
    vi.restoreAllMocks();
  });
});
