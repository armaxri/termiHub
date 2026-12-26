/** File rows dropped on a terminal pane type their paths only on the same host (#8932). */
import { afterEach, describe, expect, it } from "vitest";
import type { FileEntry } from "@/types/connection";
import {
  planTerminalFileDrop,
  registerTerminalFileDropTarget,
  terminalFileDropTargetAt,
  terminalHostOf,
} from "./fileTerminalDrop";

const file = (path: string, name = path.split("/").pop() ?? path): FileEntry => ({
  name,
  path,
  isDirectory: false,
  size: 1,
  modified: "",
  permissions: null,
  writable: null,
});

describe("planTerminalFileDrop", () => {
  it("types a local row's quoted path into a local shell", () => {
    expect(
      planTerminalFileDrop(
        [file("/home/me/a b.txt")],
        { kind: "local" },
        {
          host: { kind: "local" },
          title: "zsh",
        },
        "macos"
      )
    ).toEqual({ kind: "ok", text: "'/home/me/a b.txt'" });
  });

  it("types several paths separated by spaces", () => {
    expect(
      planTerminalFileDrop(
        [file("/a"), file("/b")],
        { kind: "local" },
        {
          host: { kind: "local" },
          title: "zsh",
        },
        "linux"
      )
    ).toEqual({ kind: "ok", text: "'/a' '/b'" });
  });

  it("gives a local Windows shell the native path", () => {
    expect(
      planTerminalFileDrop(
        [file("C:/Users/me/a.txt")],
        { kind: "local" },
        {
          host: { kind: "local" },
          title: "pwsh",
        },
        "windows"
      )
    ).toEqual({ kind: "ok", text: '"C:\\Users\\me\\a.txt"' });
  });

  it("converts a local row's path for a WSL shell", () => {
    expect(
      planTerminalFileDrop(
        [file("C:/Users/me/a.txt")],
        { kind: "local" },
        {
          host: { kind: "wsl", distro: "Ubuntu" },
          title: "Ubuntu",
        },
        "windows"
      )
    ).toEqual({ kind: "ok", text: "'/mnt/c/Users/me/a.txt'" });
    expect(
      planTerminalFileDrop(
        [file("//wsl$/Ubuntu/home/me/b")],
        { kind: "local" },
        {
          host: { kind: "wsl", distro: "Ubuntu" },
          title: "Ubuntu",
        },
        "windows"
      )
    ).toEqual({ kind: "ok", text: "'/home/me/b'" });
  });

  it("refuses a local row over a remote terminal", () => {
    expect(
      planTerminalFileDrop(
        [file("/a")],
        { kind: "local" },
        {
          host: { kind: "session", sessionId: "ssh-1" },
          title: "web01",
        }
      )
    ).toEqual({
      kind: "refuse",
      hint: "Can't type the path into “web01”: it runs on another computer",
    });
  });

  it("types a session row into that session's own terminal only", () => {
    const source = { kind: "session", sessionId: "ssh-1" } as const;
    expect(
      planTerminalFileDrop([file("/srv/x")], source, {
        host: { kind: "session", sessionId: "ssh-1" },
        title: "web01",
      })
    ).toEqual({ kind: "ok", text: "'/srv/x'" });
    expect(
      planTerminalFileDrop([file("/srv/x"), file("/srv/y")], source, {
        host: { kind: "session", sessionId: "ssh-2" },
        title: "db01",
      })
    ).toEqual({
      kind: "refuse",
      hint: "Can't type the paths into “db01”: 2 items are on another host",
    });
    expect(
      planTerminalFileDrop([file("/srv/x")], source, { host: { kind: "local" }, title: "zsh" })
    ).toEqual({ kind: "refuse", hint: "Can't type the path into “zsh”: “x” is on another host" });
  });
});

describe("terminalHostOf", () => {
  it("tells a local shell, a WSL shell and a session apart", () => {
    expect(terminalHostOf({ type: "local", config: {} }, "s")).toEqual({ kind: "local" });
    expect(terminalHostOf({ type: "local", config: { shell: "wsl:Debian" } }, "s")).toEqual({
      kind: "wsl",
      distro: "Debian",
    });
    expect(terminalHostOf({ type: "wsl", config: { distribution: "Ubuntu" } }, "s")).toEqual({
      kind: "wsl",
      distro: "Ubuntu",
    });
    expect(
      terminalHostOf({ type: "ssh", config: { host: "h", port: 22, username: "u" } }, "s1")
    ).toEqual({ kind: "session", sessionId: "s1" });
  });
});

describe("terminalFileDropTargetAt", () => {
  const unregister: Array<() => void> = [];
  afterEach(() => unregister.splice(0).forEach((u) => u()));

  function pane(rect: DOMRect) {
    const element = document.createElement("div");
    element.getBoundingClientRect = () => rect;
    const target = {
      element,
      title: "t",
      host: { kind: "local" } as const,
      insert: async () => {},
    };
    unregister.push(registerTerminalFileDropTarget(target));
    return target;
  }

  it("hits the pane whose box holds the point, never a hidden one", () => {
    pane(new DOMRect(0, 0, 0, 0));
    const shown = pane(new DOMRect(100, 100, 200, 200));
    expect(terminalFileDropTargetAt(150, 150)).toBe(shown);
    expect(terminalFileDropTargetAt(0, 0)).toBeNull();
    expect(terminalFileDropTargetAt(50, 50)).toBeNull();
    unregister.splice(0).forEach((u) => u());
    expect(terminalFileDropTargetAt(150, 150)).toBeNull();
  });
});
