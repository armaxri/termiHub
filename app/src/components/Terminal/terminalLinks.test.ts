/**
 * OSC 8 hyperlinks against the REAL `@xterm/xterm` (#7759).
 *
 * Without a `linkHandler`, xterm's own OSC 8 activation calls `confirm()` and
 * `window.open()`. These tests print OSC 8 links into a real terminal, take
 * the links xterm's own OSC link provider hands out, and activate them: the
 * activation must go through `safeOpenExternal` (the backend opener), a
 * `javascript:` or `file:` target must be refused, and a link whose text is
 * not its target must ask with the real target first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal as XTerm, type ILink } from "@xterm/xterm";

const { openExternalUrl } = vi.hoisted(() => ({
  openExternalUrl: vi.fn((_url: string) => Promise.resolve()),
}));
vi.mock("@/services/openExternalUrl", () => ({ openExternalUrl }));

import {
  activateTerminalLink,
  answerTerminalLinkConfirm,
  createTerminalLinkHandler,
  linkTextDiffersFromTarget,
  useTerminalLinkConfirmStore,
} from "./terminalLinks";

const OSC8 = (uri: string, text: string) => `\x1b]8;;${uri}\x07${text}\x1b]8;;\x07`;

/** The private link-provider handle real xterm keeps (the OSC 8 provider is first). */
interface LinkProviderCore {
  _core: {
    _linkProviderService: {
      linkProviders: { provideLinks(y: number, cb: (links: ILink[] | undefined) => void): void }[];
    };
  };
}

function write(term: XTerm, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, () => resolve()));
}

/** The OSC 8 links xterm itself finds on (1-based) row `y`. */
function oscLinks(term: XTerm, y: number): ILink[] {
  const provider = (term as unknown as LinkProviderCore)._core._linkProviderService
    .linkProviders[0];
  let found: ILink[] = [];
  provider.provideLinks(y, (links) => {
    found = links ?? [];
  });
  return found;
}

function click(link: ILink): void {
  link.activate(new MouseEvent("click"), link.text);
}

/** Let the activation's promise chain run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("OSC 8 links in a real terminal (#7759)", () => {
  let term: XTerm;
  let host: HTMLDivElement;
  let windowOpen: ReturnType<typeof vi.spyOn>;
  let windowConfirm: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    openExternalUrl.mockClear();
    windowOpen = vi.spyOn(window, "open").mockImplementation(() => null);
    windowConfirm = vi.spyOn(window, "confirm").mockImplementation(() => true);
    term = new XTerm({ cols: 80, rows: 8, allowProposedApi: true });
    term.options.linkHandler = createTerminalLinkHandler(term);
    host = document.createElement("div");
    document.body.appendChild(host);
    term.open(host);
  });

  afterEach(() => {
    answerTerminalLinkConfirm(false);
    term.dispose();
    host.remove();
    windowOpen.mockRestore();
    windowConfirm.mockRestore();
  });

  it("opens an https link whose text is its target through safeOpenExternal, never window.open", async () => {
    await write(term, OSC8("https://example.com/docs", "https://example.com/docs"));
    const [link] = oscLinks(term, 1);
    click(link);
    await flush();

    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/docs");
    expect(useTerminalLinkConfirmStore.getState().pending).toBeNull();
    expect(windowOpen).not.toHaveBeenCalled();
    expect(windowConfirm).not.toHaveBeenCalled();
  });

  it("asks with the real target when the text differs, and opens only after Open", async () => {
    await write(term, OSC8("https://evil.example/x", "https://github.com/armaxri"));
    const [link] = oscLinks(term, 1);
    click(link);
    await flush();

    expect(useTerminalLinkConfirmStore.getState().pending).toEqual({
      uri: "https://evil.example/x",
      text: "https://github.com/armaxri",
    });
    expect(openExternalUrl).not.toHaveBeenCalled();

    answerTerminalLinkConfirm(true);
    await flush();
    expect(openExternalUrl).toHaveBeenCalledWith("https://evil.example/x");
    expect(windowOpen).not.toHaveBeenCalled();
    expect(windowConfirm).not.toHaveBeenCalled();
  });

  it("opens nothing when the user cancels the question", async () => {
    await write(term, OSC8("https://evil.example/x", "click here"));
    click(oscLinks(term, 1)[0]);
    await flush();

    answerTerminalLinkConfirm(false);
    await flush();
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(useTerminalLinkConfirmStore.getState().pending).toBeNull();
  });

  it.each(["javascript:alert(1)", "file:///etc/passwd"])(
    "never activates a %s link",
    async (uri) => {
      await write(term, OSC8(uri, "https://github.com/"));
      for (const link of oscLinks(term, 1)) click(link);
      await flush();

      expect(openExternalUrl).not.toHaveBeenCalled();
      expect(windowOpen).not.toHaveBeenCalled();
      expect(windowConfirm).not.toHaveBeenCalled();
    }
  );

  it("shows the real target as the tooltip while hovering", async () => {
    await write(term, OSC8("https://evil.example/x", "docs"));
    const [link] = oscLinks(term, 1);
    link.hover?.(new MouseEvent("mouseover"), link.text);
    expect(term.element?.title).toBe("https://evil.example/x");
    link.leave?.(new MouseEvent("mouseout"), link.text);
    expect(term.element?.hasAttribute("title")).toBe(false);
  });
});

describe("activateTerminalLink (#7759)", () => {
  beforeEach(() => openExternalUrl.mockClear());
  afterEach(() => answerTerminalLinkConfirm(false));

  it.each(["javascript:alert(1)", "file:///etc/passwd"])(
    "refuses %s without asking",
    async (uri) => {
      await expect(activateTerminalLink(uri, "https://github.com/")).resolves.toBe(false);
      expect(useTerminalLinkConfirmStore.getState().pending).toBeNull();
      expect(openExternalUrl).not.toHaveBeenCalled();
    }
  );

  it("a newer question cancels the older one", async () => {
    const first = activateTerminalLink("https://a.example/", "a");
    const second = activateTerminalLink("https://b.example/", "b");
    await expect(first).resolves.toBe(false);
    expect(useTerminalLinkConfirmStore.getState().pending?.uri).toBe("https://b.example/");
    answerTerminalLinkConfirm(true);
    await expect(second).resolves.toBe(true);
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    expect(openExternalUrl).toHaveBeenCalledWith("https://b.example/");
  });
});

describe("linkTextDiffersFromTarget", () => {
  it.each([
    ["https://example.com/", "https://example.com/", false],
    ["https://example.com", "https://example.com/", false],
    [" https://example.com/ ", "https://example.com/", false],
    ["https://github.com/", "https://evil.example/", true],
    ["docs", "https://example.com/", true],
  ])("%j vs %j -> %s", (text, uri, differs) => {
    expect(linkTextDiffersFromTarget(text, uri)).toBe(differs);
  });
});
