import { describe, expect, it } from "vitest";
import {
  addressOfBytes,
  appendToName,
  decodeBytes,
  displayAddress,
  displayAddressesIn,
  encodeBytes,
  entryNameKey,
  joinBytes,
  joinEntryName,
  rawAddress,
  rawBasename,
  rawBytes,
  rawCrumbs,
  rawParentDir,
  resolveTypedPath,
} from "./rawPath";
import {
  getBasename,
  joinPath,
  joinRemotePath,
  normalizeDirPath,
  parentDir,
  toDisplayPath,
} from "./paths";
import { splitPathSegments } from "./fileBrowserNav";
import { isSameOrDescendant } from "./fileDragMove";

const bytes = (...parts: (string | number[])[]): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? Array.from(new TextEncoder().encode(p)) : p))
  );

/** `/srv/caf\xE9` — a Latin-1 folder name, not valid UTF-8. */
const FOLDER = addressOfBytes(bytes("/srv/caf", [0xe9]));

describe("rawPath (#7842)", () => {
  it("encodes base64url without padding, as the backend does", () => {
    expect(encodeBytes(bytes("caf", [0xe9], ".txt"))).toBe("Y2Fm6S50eHQ");
    expect(encodeBytes(Uint8Array.from([0xfb, 0xff]))).toBe("-_8");
    expect(encodeBytes(bytes(""))).toBe("");
    for (let len = 0; len < 64; len++) {
      const all = Uint8Array.from({ length: len }, (_, i) => (i * 37) & 0xff);
      expect(decodeBytes(encodeBytes(all))).toEqual(all);
    }
  });

  it("refuses a malformed encoding", () => {
    expect(decodeBytes("Z")).toBeNull();
    expect(decodeBytes("Zh")).toBeNull();
    expect(decodeBytes("Zm9v=")).toBeNull();
    expect(decodeBytes("Zm/v")).toBeNull();
  });

  it("gives bytes that decode as text, and the rest as a raw address", () => {
    expect(addressOfBytes(bytes("/srv/cafe"))).toBe("/srv/cafe");
    expect(FOLDER).toBe(rawAddress(encodeBytes(bytes("/srv/caf", [0xe9]))));
    expect(rawBytes(FOLDER)).toEqual(bytes("/srv/caf", [0xe9]));
    expect(rawBytes("/srv/cafe")).toBeNull();
    expect(displayAddress(FOLDER)).toBe("/srv/caf�");
    expect(displayAddress("/srv/cafe")).toBe("/srv/cafe");
  });

  it("shows every raw address inside a text, and never a NUL (#7867)", () => {
    const other = rawAddress(encodeBytes(bytes("/a", [0xff])));
    expect(displayAddressesIn(`copy ${FOLDER} → ${other}: done`)).toBe(
      "copy /srv/caf\uFFFD → /a\uFFFD: done"
    );
    expect(displayAddressesIn("no raw path here")).toBe("no raw path here");
    // A malformed one is not decoded, but loses its NUL.
    expect(displayAddressesIn("bad \u0000raw:Z!")).toBe("bad raw:Z!");
  });

  it("builds a child of a raw folder on its bytes and walks back up", () => {
    const child = joinPath(FOLDER, "notes.txt");
    expect(rawBytes(child)).toEqual(bytes("/srv/caf", [0xe9], "/notes.txt"));
    expect(parentDir(child)).toBe(FOLDER);
    expect(parentDir(FOLDER)).toBe("/srv");
    expect(parentDir(parentDir(FOLDER))).toBe("/");
    expect(getBasename(child)).toBe("notes.txt");
    expect(getBasename(FOLDER)).toBe("caf�");
    expect(rawBasename("/plain")).toBeNull();
    expect(rawParentDir("/plain")).toBeNull();
    expect(normalizeDirPath(FOLDER)).toBe(FOLDER);
    expect(toDisplayPath(child, "linux")).toBe("/srv/caf�/notes.txt");
  });

  it("joins raw name bytes onto a text folder, and a deep raw tree", () => {
    const name = bytes("x", [0xff]);
    const inText = joinBytes("/home/me/", name);
    expect(rawBytes(inText)).toEqual(bytes("/home/me/x", [0xff]));
    const deep = joinPath(joinPath(FOLDER, "a"), "b");
    expect(rawBytes(deep)).toEqual(bytes("/srv/caf", [0xe9], "/a/b"));
  });

  it("lists a raw path's breadcrumb by bytes, each prefix as its own address", () => {
    const crumbs = rawCrumbs(joinPath(FOLDER, "sub"));
    expect(crumbs?.map((c) => c.label)).toEqual(["/", "srv", "caf�", "sub"]);
    expect(crumbs?.map((c) => c.path)).toEqual(["/", "/srv", FOLDER, joinPath(FOLDER, "sub")]);
    expect(splitPathSegments(FOLDER).map((c) => c.path)).toEqual(["/", "/srv", FOLDER]);
  });

  it("keys a name that is not valid UTF-8 by its bytes, never by its lossy twin", () => {
    const raw = { name: "caf�", path: FOLDER };
    const twin = { name: "caf�", path: "/srv/caf�" };
    expect(entryNameKey(raw)).not.toBe(entryNameKey(twin));
    expect(entryNameKey(twin)).toBe("caf�");
    // A decodable name below a raw folder is keyed by its text.
    expect(entryNameKey({ name: "sub", path: joinPath(FOLDER, "sub") })).toBe("sub");
  });

  it("copies a raw name into another folder under its own bytes", () => {
    const dest = joinEntryName("/tmp/out", { name: "caf�", path: FOLDER }, joinPath);
    expect(rawBytes(dest)).toEqual(bytes("/tmp/out/caf", [0xe9]));
    expect(joinEntryName("/tmp/out", { name: "a.txt", path: "/x/a.txt" }, joinPath)).toBe(
      "/tmp/out/a.txt"
    );
  });

  it("tells a raw folder's own subtree by its bytes", () => {
    expect(isSameOrDescendant(FOLDER, joinPath(FOLDER, "sub"))).toBe(true);
    expect(isSameOrDescendant(FOLDER, FOLDER)).toBe(true);
    expect(isSameOrDescendant(FOLDER, "/srv")).toBe(false);
    const sibling = addressOfBytes(bytes("/srv/caf", [0xe9], "x"));
    expect(isSameOrDescendant(FOLDER, sibling)).toBe(false);
  });
});

describe("session path joins below a raw folder (#7865)", () => {
  it("joinRemotePath joins a raw folder on its bytes", () => {
    expect(joinRemotePath(FOLDER, "new.txt")).toBe(
      addressOfBytes(bytes("/srv/caf", [0xe9], "/new.txt"))
    );
    expect(rawBytes(joinRemotePath(FOLDER, "new.txt"))).not.toBeNull();
  });

  it("joinRemotePath joins a text folder as text, keeping a backslash in a name", () => {
    expect(joinRemotePath("/", "a")).toBe("/a");
    expect(joinRemotePath("/srv", "a")).toBe("/srv/a");
    expect(joinRemotePath("/srv/", "a")).toBe("/srv/a");
    expect(joinRemotePath("/srv/a\\b", "c")).toBe("/srv/a\\b/c");
  });

  it("appendToName appends to a raw address's bytes, decodably", () => {
    const file = addressOfBytes(bytes("/srv/caf", [0xe9], "/b.txt"));
    expect(appendToName(file, ".old")).toBe(
      addressOfBytes(bytes("/srv/caf", [0xe9], "/b.txt.old"))
    );
    expect(appendToName(FOLDER, "-1")).toBe(addressOfBytes(bytes("/srv/caf", [0xe9], "-1")));
  });

  it("appendToName appends to a text path as text", () => {
    expect(appendToName("/srv/b.txt", ".old")).toBe("/srv/b.txt.old");
  });
});

describe("resolveTypedPath (#7866)", () => {
  const SUB = joinPath(FOLDER, "sub");

  it("maps the shown text of the current raw folder back to its address", () => {
    expect(resolveTypedPath("/srv/caf�/sub", SUB)).toEqual({ kind: "path", path: SUB });
    expect(resolveTypedPath("/srv/caf�/sub/", SUB)).toEqual({ kind: "path", path: SUB });
  });

  it("keeps the bytes of a raw ancestor the user left unchanged", () => {
    expect(resolveTypedPath("/srv/caf�", SUB)).toEqual({ kind: "path", path: FOLDER });
    const deeper = resolveTypedPath("/srv/caf�/sub/deeper/x", SUB);
    expect(deeper.kind).toBe("path");
    if (deeper.kind === "path") {
      expect(rawBytes(deeper.path)).toEqual(bytes("/srv/caf", [0xe9], "/sub/deeper/x"));
    }
    const sibling = resolveTypedPath("/srv/caf�/other/", SUB);
    if (sibling.kind === "path") {
      expect(rawBytes(sibling.path)).toEqual(bytes("/srv/caf", [0xe9], "/other"));
    } else {
      throw new Error("expected a path");
    }
  });

  it("passes plain text paths through unchanged", () => {
    expect(resolveTypedPath("/srv", SUB)).toEqual({ kind: "path", path: "/srv" });
    expect(resolveTypedPath("/home/me", "/tmp")).toEqual({ kind: "path", path: "/home/me" });
    expect(resolveTypedPath("relative/x", SUB)).toEqual({ kind: "path", path: "relative/x" });
  });

  it("refuses a typed U+FFFD that is not a kept raw prefix (the lossy twin)", () => {
    // Typed in a text folder: could be the raw folder or a folder really named so.
    expect(resolveTypedPath("/srv/caf�", "/srv")).toEqual({ kind: "lossy" });
    // A U+FFFD typed below the kept raw prefix names nothing by its bytes.
    expect(resolveTypedPath("/srv/caf�/sub/x�", SUB)).toEqual({ kind: "lossy" });
    // A different spelling of the shown prefix is not the raw folder.
    expect(resolveTypedPath("/srv/caf��", SUB)).toEqual({ kind: "lossy" });
    expect(resolveTypedPath("/other/caf�", SUB)).toEqual({ kind: "lossy" });
    expect(resolveTypedPath("caf�", "/srv")).toEqual({ kind: "lossy" });
  });
});
