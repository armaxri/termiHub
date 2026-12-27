import { describe, it, expect, beforeEach } from "vitest";
import { installMemoryStorage } from "@/test/memoryStorage";
import {
  LAST_DOWNLOAD_FOLDER_KEY,
  folderOfPickedFile,
  lastDownloadFolder,
  rememberDownloadFolder,
  saveDialogDefaultPath,
} from "./lastDownloadFolder";

describe("lastDownloadFolder (#9407)", () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it("is unset before the first download", () => {
    expect(lastDownloadFolder()).toBeUndefined();
  });

  it("returns the folder it was told to remember", () => {
    rememberDownloadFolder("/home/me/Downloads");
    expect(lastDownloadFolder()).toBe("/home/me/Downloads");
    expect(window.localStorage.getItem(LAST_DOWNLOAD_FOLDER_KEY)).toBe("/home/me/Downloads");
  });

  it("ignores an empty folder", () => {
    rememberDownloadFolder("/kept");
    rememberDownloadFolder("");
    expect(lastDownloadFolder()).toBe("/kept");
  });

  it("never throws when storage is blocked", () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    expect(() => rememberDownloadFolder("/x")).not.toThrow();
    expect(lastDownloadFolder()).toBeUndefined();
  });
});

describe("folderOfPickedFile", () => {
  it("cuts the name off either separator", () => {
    expect(folderOfPickedFile("/home/me/a.txt")).toBe("/home/me");
    expect(folderOfPickedFile("C:\\Users\\me\\a.txt")).toBe("C:\\Users\\me");
  });

  it("keeps a root whole", () => {
    expect(folderOfPickedFile("/a.txt")).toBe("/");
    expect(folderOfPickedFile("C:\\a.txt")).toBe("C:\\");
  });

  it("has no folder for a bare name", () => {
    expect(folderOfPickedFile("a.txt")).toBeNull();
  });
});

describe("saveDialogDefaultPath", () => {
  beforeEach(() => {
    installMemoryStorage();
  });

  it("is the bare name before the first download", () => {
    expect(saveDialogDefaultPath("a.bin")).toBe("a.bin");
  });

  it("puts the name in the last download folder, with its separator", () => {
    rememberDownloadFolder("/home/me/Downloads");
    expect(saveDialogDefaultPath("a.bin")).toBe("/home/me/Downloads/a.bin");
    rememberDownloadFolder("C:\\Users\\me");
    expect(saveDialogDefaultPath("a.bin")).toBe("C:\\Users\\me\\a.bin");
    rememberDownloadFolder("/");
    expect(saveDialogDefaultPath("a.bin")).toBe("/a.bin");
  });
});
