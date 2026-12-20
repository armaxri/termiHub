import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SaveErrorBanner } from "./SaveErrorBanner";
import { MEANING_TONE_CLASS } from "@/utils/meaningIcons";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** The declarations of the first rule whose selector list names `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[},\\s])${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css);
  return match?.[1] ?? "";
}

describe("SaveErrorBanner tone (#8238)", () => {
  it("draws the failure octagon red while the banner text keeps --text-primary", () => {
    act(() => {
      root.render(
        <SaveErrorBanner
          failure={{
            verb: "save",
            title: "Couldn't save notes.txt",
            reason: "Permission denied",
            permission: true,
            connectionLost: false,
            hint: null,
          }}
          onDismiss={() => {}}
        />
      );
    });
    const banner = container.querySelector('[data-testid="file-editor-save-error"]')!;
    const glyph = banner.querySelector('[data-icon="failure"]');
    expect(glyph).not.toBeNull();
    expect(glyph!.classList.contains(MEANING_TONE_CLASS.failure)).toBe(true);

    const uiCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "..", "ui", "ui.css"),
      "utf8"
    );
    expect(ruleBody(uiCss, `svg.${MEANING_TONE_CLASS.failure}`)).toMatch(
      /color:\s*var\(--color-error\)/
    );
    expect(ruleBody(uiCss, `svg.${MEANING_TONE_CLASS.warning}`)).toMatch(
      /color:\s*var\(--color-warning\)/
    );
    const editorCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "FileEditor.css"),
      "utf8"
    );
    expect(ruleBody(editorCss, ".file-editor__save-error")).toMatch(
      /color:\s*var\(--text-primary\)/
    );
  });
});
