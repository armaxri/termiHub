// @vitest-environment node
/**
 * No native tooltips in the file editor (#9873): its toolbar (Save, Save with
 * sudo, the Read-only / FTP / sudo badges, the file path) and its banners and
 * dialogs. Every hover hint there goes through the shared `Tooltip` (an off
 * Save through the shared `Button`'s `disabledReason`, a hint through its
 * `tooltip`, the cut path through `CutName`'s): a native `title=` opens late,
 * in the OS style, never on keyboard focus and never on a disabled button in
 * WebKit. `Button` and `Badge` forward a `title` to the DOM, so a `title=` on
 * them counts as native too. A component's own `title` prop (a dialog's, an
 * empty state's) is fine.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SRC, componentSources, nativeTitles } from "./nativeTitles";

/** Components that forward `title` to the DOM as a native tooltip. */
const FORWARDING = ["Button", "Badge"];

/** The native titles of `file`, each prefixed with the file. */
function offendersIn(file: string): string[] {
  return nativeTitles(readFileSync(`${SRC}${file}`, "utf8"), FORWARDING).map(
    (hit) => `${file} ${hit}`
  );
}

describe("file editor: no native tooltips (#9873)", () => {
  const files = componentSources("components/FileEditor");

  it("finds the components", () => {
    expect(files).toContain("components/FileEditor/FileEditor.tsx");
    expect(files).toContain("components/FileEditor/EditorFilePath.tsx");
    expect(files).toContain("components/FileEditor/SaveErrorBanner.tsx");
    expect(files).toContain("components/FileEditor/CompareDialog.tsx");
  });

  it("puts no native title= on an element, a Button or a Badge", () => {
    const offenders = files.flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("catches a Badge's title and leaves a Modal's alone", () => {
    expect(nativeTitles('<Badge\n  tone="info"\n  title={limits}\n>', FORWARDING)).toEqual([
      "line 3: <Badge title=…>",
    ]);
    expect(nativeTitles('<Modal open title="Save a copy">', FORWARDING)).toEqual([]);
  });
});
