import { describe, it, expect, vi, beforeEach } from "vitest";
import { installMemoryStorage } from "@/test/memoryStorage";

const saveMock = vi.hoisted(() =>
  vi.fn((_options: unknown): Promise<string | null> => Promise.resolve(null))
);
vi.mock("@/services/nativeDialog", () => ({
  save: (options: unknown) => saveMock(options),
}));
const downloadToLocalMock = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock("@/services/paneTransfer", () => ({
  downloadToLocal: downloadToLocalMock,
}));
vi.mock("./transferFeedback", () => ({
  pickPathOrReport: (_label: string, pick: () => Promise<string | null>) => pick(),
  runButtonLeg: (_q: boolean, _verb: string, _name: string, leg: () => Promise<boolean>) => leg(),
}));

import { lastDownloadFolder, rememberDownloadFolder } from "./lastDownloadFolder";
import { downloadSessionFile } from "./sessionFileDownload";

const remote = { sessionId: "s-1", queueCapable: true };

/** The editor's binary-file pane download (#8661) shares the browser's words and folder (#9407). */
describe("downloadSessionFile", () => {
  beforeEach(() => {
    installMemoryStorage();
    saveMock.mockReset();
    downloadToLocalMock.mockClear();
  });

  it("titles its dialog as the file browser's Download picker", async () => {
    await downloadSessionFile(remote, "/srv/a.bin", "a.bin");
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Download “a.bin” to…", defaultPath: "a.bin" })
    );
  });

  it("opens in the last download folder and remembers the folder picked", async () => {
    rememberDownloadFolder("/home/me/Downloads");
    saveMock.mockResolvedValueOnce("/home/me/bin/a.bin");
    await expect(downloadSessionFile(remote, "/srv/a.bin", "a.bin")).resolves.toBe(true);
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: "/home/me/Downloads/a.bin" })
    );
    expect(downloadToLocalMock).toHaveBeenCalledWith(
      remote,
      "/srv/a.bin",
      "/home/me/bin/a.bin",
      true
    );
    expect(lastDownloadFolder()).toBe("/home/me/bin");
  });
});
