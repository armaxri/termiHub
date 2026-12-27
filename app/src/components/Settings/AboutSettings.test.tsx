import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { AboutSettings } from "./AboutSettings";
import { withTooltip } from "@/test/tooltip";
import { useAppStore } from "@/store/appStore";
import { useReportProblemStore } from "@/components/Help/reportProblemStore";
import { welcomePurpose } from "@/components/SplitView/EmptyWindowState";
import { productSentence } from "@/utils/productCopy";
import type { ConnectionTypeInfo } from "@/types/generated/ConnectionTypeInfo";

vi.mock("@/utils/frontendLog", () => ({
  frontendLog: vi.fn(),
}));

const { invoke } = await import("@tauri-apps/api/core");
const mockedInvoke = vi.mocked(invoke);

const { openExternalUrl: openUrl } = await import("@/services/openExternalUrl");
// setup.ts mocks the entire module; vi.mocked gives typed access to the spy
const mockedOpenUrl = vi.mocked(openUrl);

let container: HTMLDivElement;
let root: Root;

async function render() {
  await act(async () => {
    root.render(withTooltip(<AboutSettings />));
  });
}

describe("AboutSettings", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    mockedInvoke.mockImplementation((cmd, args) => {
      // The made-up machine's redactor has nothing to mask in build info.
      if (cmd === "redact_diagnostic_text") return Promise.resolve((args as { text: string }).text);
      if (cmd === "get_app_info")
        return Promise.resolve({
          version: "1.2.3",
          gitHash: "abc1234",
          isDev: false,
          buildBranch: "main",
          buildCommitTime: null,
        });
      return Promise.resolve(undefined);
    });

    mockedOpenUrl.mockClear();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.clearAllMocks();
  });

  it("has no heading of its own: the About dialog's title names it (#8409)", async () => {
    await render();
    expect(container.querySelector(".settings-section__heading")).toBeNull();
  });

  it("shows License in the build-info block's one label column (#8409)", async () => {
    await render();
    const license = container.querySelector("[data-testid='about-license']");
    expect(license?.textContent).toBe("MIT");
    expect(license?.closest(".build-info__rows")).toBe(
      container.querySelector("[data-testid='about-build-info'] .build-info__rows")
    );
  });

  it("shows identifiers in monospace and words in the text font, one rule per value (#8454)", async () => {
    await render();
    await act(async () => {
      await Promise.resolve();
    });
    const isId = (id: string) =>
      container
        .querySelector(`[data-testid='${id}']`)
        ?.classList.contains("ui-details__value--mono");
    expect(isId("about-version")).toBe(true);
    expect(isId("about-git-hash")).toBe(true);
    expect(isId("about-build-info-branch")).toBe(true);
    expect(isId("about-build-info-buildDate")).toBe(false);
    expect(isId("about-build-info-os")).toBe(false);
    const license = container.querySelector("[data-testid='about-license']");
    expect(license?.closest(".ui-details__value--mono")).toBeNull();
    // Every value, identifier or word, is a row of the shared DetailsList (#9678).
    const values = container.querySelectorAll("[data-testid='about-build-info'] dd");
    expect(values).toHaveLength(6);
    values.forEach((dd) => expect(dd.closest("dl")?.classList.contains("ui-details")).toBe(true));
    values.forEach((dd) =>
      expect(dd.parentElement?.classList.contains("ui-details__row")).toBe(true)
    );
  });

  it("shows the app name", async () => {
    await render();
    expect(container.textContent).toContain("termiHub");
  });

  it("shows the version after app info loads", async () => {
    await render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("[data-testid='about-version']")?.textContent).toContain(
      "1.2.3"
    );
  });

  it("shows the git hash after app info loads", async () => {
    await render();
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector("[data-testid='about-git-hash']")?.textContent).toContain(
      "abc1234"
    );
  });

  it("shows a project description / tagline", async () => {
    await render();
    expect(container.querySelector("[data-testid='about-description']")).not.toBeNull();
  });

  it("shows the MIT license label", async () => {
    await render();
    expect(container.textContent).toContain("MIT");
  });

  it("has a GitHub repository link button", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-github-link']");
    expect(btn).not.toBeNull();
  });

  it("opens the GitHub URL when the link button is clicked", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-github-link']") as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith("https://github.com/armaxri/termiHub");
  });

  it("has a link to the full license text", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-license-link']");
    expect(btn).not.toBeNull();
  });

  it("opens the license URL when the license link is clicked", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-license-link']") as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/blob/v1.2.3/LICENSE"
    );
  });

  it("has a privacy link", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-privacy-link']");
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("Privacy");
  });

  it("opens the privacy notice on GitHub in the browser when the privacy link is clicked", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-privacy-link']") as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    expect(mockedOpenUrl).toHaveBeenCalledWith(
      "https://github.com/armaxri/termiHub/blob/v1.2.3/docs/privacy.md"
    );
  });

  it("has a link to the third-party licenses", async () => {
    await render();
    const btn = container.querySelector("[data-testid='about-third-party-licenses-link']");
    expect(btn).not.toBeNull();
    expect(btn?.textContent).toContain("Third-party licenses");
  });

  it("opens the bundled third-party notices viewer when the link is clicked", async () => {
    mockedInvoke.mockImplementation((cmd) => {
      if (cmd === "get_third_party_notices") return Promise.resolve("serde 1.0 - MIT");
      return Promise.resolve(undefined);
    });
    await render();
    const btn = container.querySelector(
      "[data-testid='about-third-party-licenses-link']"
    ) as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    expect(mockedInvoke).toHaveBeenCalledWith("get_third_party_notices");
    expect(
      document.querySelector("[data-testid='third-party-notices-text']")?.textContent
    ).toContain("serde 1.0 - MIT");
    expect(mockedOpenUrl).not.toHaveBeenCalled();
  });

  describe("help route (#6900)", () => {
    const byId = (id: string) => container.querySelector<HTMLElement>(`[data-testid='${id}']`);
    const settle = () =>
      act(async () => {
        await Promise.resolve();
      });

    it("says what termiHub is in the first-run words, with Telnet capitalized", async () => {
      const connectionTypes = [
        { typeId: "ssh", displayName: "SSH" },
        { typeId: "telnet", displayName: "Telnet" },
        { typeId: "rdp", displayName: "RDP" },
      ] as ConnectionTypeInfo[];
      useAppStore.setState({ connectionTypes });
      try {
        await render();
        const tagline = byId("about-description")?.textContent ?? "";
        expect(tagline).toBe("termiHub keeps your SSH, Telnet and RDP connections in one place.");
        const types = "SSH, Telnet and RDP";
        expect(welcomePurpose(types).startsWith(productSentence(types))).toBe(true);
        expect(tagline).not.toContain("telnet");
      } finally {
        useAppStore.setState({ connectionTypes: [] });
      }
    });

    it("copies the same build-info block as Settings > Updates (#7020)", async () => {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await render();
      await settle();
      const copy = byId("about-copy-build-info");
      expect(copy?.textContent).toBe("Copy build info");
      await act(async () => {
        copy!.click();
      });
      expect(mockedInvoke).toHaveBeenCalledWith("redact_diagnostic_text", expect.anything());
      const copied = vi.mocked(writeText).mock.calls[0][0];
      expect(copied).toMatch(/^Version: v1\.2\.3\nBuild: abc1234\nBuild date: unknown\n/);
      expect(copied).toContain("Branch: main");
      expect(copied).toContain("OS: ");
    });

    it("shows the same Check for updates button as Updates (#8409)", async () => {
      await render();
      const button = byId("about-check-updates")!;
      expect(button.tagName).toBe("BUTTON");
      expect(button.textContent).toBe("Check for updates");
      expect(button.className).toContain("ui-btn--secondary");
    });

    it("runs the check and shows its result in Settings ▸ Updates (#8409, #9373)", async () => {
      const checkForUpdates = vi.fn().mockResolvedValue(undefined);
      const openSettingsTab = vi.fn();
      useAppStore.setState({ checkForUpdates, openSettingsTab, overlayView: "about" });
      await render();
      await act(async () => {
        byId("about-check-updates")!.click();
      });
      expect(checkForUpdates).toHaveBeenCalledWith(true);
      // Updates has one home: About closes and the Settings tab opens (#9373).
      expect(openSettingsTab).toHaveBeenCalledWith({ category: "updates" });
      expect(useAppStore.getState().overlayView).toBeNull();
    });

    it("opens the documentation", async () => {
      await render();
      await act(async () => {
        byId("about-docs-link")!.click();
      });
      // The installed version's own user guide (#9475), not the README.
      expect(mockedOpenUrl).toHaveBeenCalledWith(
        "https://github.com/armaxri/termiHub/blob/v1.2.3/docs/user-guide.md"
      );
    });

    it("opens the installed version's release notes", async () => {
      await render();
      await settle();
      const button = byId("about-release-notes-link")!;
      expect(button.textContent).toContain("Release notes for v1.2.3");
      await act(async () => {
        button.click();
      });
      expect(mockedOpenUrl).toHaveBeenCalledWith(
        "https://github.com/armaxri/termiHub/releases/tag/v1.2.3"
      );
    });

    it("opens Report a problem without sending anything", async () => {
      useReportProblemStore.setState({ open: false });
      await render();
      await act(async () => {
        byId("about-report-problem")!.click();
      });
      expect(useReportProblemStore.getState().open).toBe(true);
      expect(mockedOpenUrl).not.toHaveBeenCalled();
    });
  });

  describe("links that open the browser (#9112)", () => {
    const BROWSER = [
      "about-docs-link",
      "about-release-notes-link",
      "about-github-link",
      "about-license-link",
      "about-privacy-link",
    ];
    const IN_APP = ["about-report-problem", "about-third-party-licenses-link"];
    const mark = (id: string) =>
      container.querySelector(`[data-testid='${id}'] [data-testid='external-mark']`);

    it("marks every link that opens the browser with the shared marker", async () => {
      await render();
      for (const id of BROWSER) {
        expect(mark(id), id).not.toBeNull();
        expect(container.querySelector(`[data-testid='${id}']`)?.textContent).toContain(
          "(opens in browser)"
        );
      }
    });

    it("leaves the actions that stay in termiHub unmarked", async () => {
      await render();
      for (const id of IN_APP) expect(mark(id), id).toBeNull();
    });

    it("keeps a subject icon on View license, not a second external glyph", async () => {
      await render();
      const license = container.querySelector("[data-testid='about-license-link']");
      expect(license?.querySelectorAll("svg")).toHaveLength(2);
      expect(license?.querySelector(".ui-btn__icon svg.lucide-external-link")).toBeNull();
    });

    it("labels the two link rows Help and Project & legal", async () => {
      await render();
      const help = container.querySelector("[data-testid='about-help-actions-label']");
      const project = container.querySelector("[data-testid='about-project-actions-label']");
      expect(help?.textContent).toBe("Help");
      expect(project?.textContent).toBe("Project & legal");
      expect(
        container
          .querySelector("[data-testid='about-github-link']")
          ?.closest("[role='group']")
          ?.getAttribute("aria-labelledby")
      ).toBe("about-project-actions-label");
    });
  });
});
