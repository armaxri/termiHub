import { save } from "@/services/nativeDialog";
import { toast } from "@/components/ui";
import { saveExportFile } from "@/services/api";
import { savedFileName, toastSavedFile } from "@/utils/savedFileToast";
import {
  getDefaultBindings,
  formatActionBindings,
  formatBindingForDisplay,
  formatComboForDisplay,
  formatHotkeyForDisplay,
  isUnboundCombo,
} from "@/services/keybindings";
import { KeyBinding, KeyCombo } from "@/types/keybindings";
import { resolveUiLocale } from "@/utils/locale";
import { isMac } from "@/utils/platform";
import {
  SET_UNSET_SHORTCUT_TEXT,
  UNSET_SHORTCUT_TEXT,
  unsetShortcutsSentence,
} from "@/components/KeyboardShortcuts/unsetShortcutText";
import {
  automationShortcutGroup,
  shortcutListModel,
  type ShortcutListRow,
} from "@/components/KeyboardShortcuts/shortcutListModel";
import type { Automation } from "@/types/generated/Automation";

const CHEAT_SHEET_FILENAME = "termihub-shortcuts.html";

/**
 * Which platforms the cheat sheet lists (#4711): `"current"` prints one key
 * column for the running platform; `"all"` prints a Win / Linux and a macOS
 * column, handy when sharing the sheet with users on another OS.
 */
export type CheatSheetPlatforms = "current" | "all";

/** Options for {@link buildCheatSheetHtml} and {@link exportCheatSheet}. */
export interface CheatSheetOptions {
  /**
   * Whether experimental features are enabled (the caller passes
   * `useExperimentalFeatures()`). When false (the default), shortcut groups for
   * gated connection types, such as Remote Desktop, are left out (#5403).
   */
  experimental?: boolean;
  /**
   * The automation library (#9776): the ones with a hotkey are listed in a
   * last "Automations" group. Omitted: none.
   */
  automations?: readonly Automation[];
}

/** Display text for a combo, or `null` for none / an explicit unbind (#8538). */
function bindingText(combo: KeyCombo | KeyCombo[] | null, mac: boolean): string | null {
  return combo && !isUnboundCombo(combo) ? formatBindingForDisplay(combo, mac) : null;
}

/** Text safe to put in the sheet's HTML. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * A binding's key text for one platform, or `null` when it has none. The
 * running platform shows the effective binding (user override or default);
 * the other platform shows its built-in default, since overrides are stored
 * for this machine only.
 */
function platformBindingText(binding: KeyBinding, mac: boolean): string | null {
  if (mac === isMac()) return formatActionBindings(binding.action, mac);
  const text = bindingText(mac ? binding.macDefault : binding.winLinuxDefault, mac);
  if (text === null) return null;
  const alternates = (mac ? binding.macAlternates : binding.winLinuxAlternates) ?? [];
  return [text, ...alternates.map((c) => formatComboForDisplay(c, mac))].join(" / ");
}

/**
 * A row's keys for one platform, all on its one row (#9774): the one that
 * yields to a terminal first, the other saying "in terminals", as the
 * overlay writes them. "Not set" is plain text, never a key cap (#8538). The
 * running platform also keeps the overlay's layout notes.
 */
function keysCell(row: ShortcutListRow, mac: boolean): string {
  const members = rowKeyTexts(row, mac);
  if (members.length === 0) return `<span class="unset">${UNSET_SHORTCUT_TEXT}</span>`;
  return members
    .map(
      ({ text, note }) =>
        `<kbd>${escapeHtml(text)}</kbd>${note ? ` <span class="note">${escapeHtml(note)}</span>` : ""}`
    )
    .join(" ");
}

/** A row's keys for one platform, with their notes; empty when it has none. */
function rowKeyTexts(row: ShortcutListRow, mac: boolean): { text: string; note: string | null }[] {
  if (mac === isMac()) return row.keys.map((k) => ({ text: k.text, note: k.note }));
  return orderedKeys(row).flatMap(({ binding, inTerminals }) => {
    const text = platformBindingText(binding, mac);
    return text === null ? [] : [{ text, note: inTerminals ? "in terminals" : null }];
  });
}

/** A row's bindings in key order, whether bound on this platform or not. */
function orderedKeys(row: ShortcutListRow): { binding: KeyBinding; inTerminals: boolean }[] {
  const yields = row.members.some((b) => b.scope === "yields-to-terminal");
  const first = row.members.filter((b) => yields && b.scope === "yields-to-terminal");
  const rest = row.members.filter((b) => !first.includes(b));
  return [...first, ...rest].map((binding) => ({
    binding,
    inTerminals: yields && row.members.length > 1 && binding.scope !== "yields-to-terminal",
  }));
}

/** A row's action cell: its name, "Changed" as a word, and where it works (#9774). */
function actionCell(row: ShortcutListRow): string {
  const changed = row.changed ? ' <span class="changed">Changed</span>' : "";
  const scope = row.scopeHint ? `<span class="scope">${escapeHtml(row.scopeHint)}</span>` : "";
  return `${escapeHtml(row.name)}${changed}${scope}`;
}

/**
 * The automations' hotkeys as the sheet's last group (#9776), each platform
 * column in its own words; empty when no automation has a hotkey.
 */
function automationsGroupHtml(
  automations: readonly Automation[],
  platforms: readonly boolean[],
  tableHead: string
): string {
  const group = automationShortcutGroup(automations);
  if (!group) return "";
  const rows = group.rows
    .map((row) => {
      const cells = platforms
        .map((mac) => {
          const keys = row.bindings
            .map((b) => `<kbd>${escapeHtml(formatHotkeyForDisplay(b, mac))}</kbd>`)
            .join(" ");
          return `<td class="key">${keys}</td>`;
        })
        .join("");
      return `<tr><td class="action">${escapeHtml(row.name)}</td>${cells}</tr>`;
    })
    .join("");
  return `<div class="group">
          <h3>${escapeHtml(group.label)}</h3>
          <table>${tableHead}<tbody>${rows}</tbody></table>
        </div>`;
}

/**
 * Build a self-contained HTML document for the keyboard shortcut cheat sheet.
 *
 * @param platforms - `"current"` (default) for the running platform only, or
 *   `"all"` for a Win / Linux and a macOS column.
 * @param options - see {@link CheatSheetOptions}.
 */
export function buildCheatSheetHtml(
  platforms: CheatSheetPlatforms = "current",
  { experimental = false, automations = [] }: CheatSheetOptions = {}
): string {
  // The one shortcut list (#9774): the groups, names, scope hints and
  // "Changed" marks of the overlay and Settings ▸ Keyboard.
  const allPlatforms = platforms === "all";
  // The sheet answers "which keys exist" (#9775): only rows with a key on a
  // listed platform, then one line counting the rest.
  const sheetPlatforms = allPlatforms ? [false, true] : [isMac()];
  const hasKey = (row: ShortcutListRow) =>
    sheetPlatforms.some((mac) => rowKeyTexts(row, mac).length > 0);
  const allGroups = shortcutListModel(getDefaultBindings(), { experimental });
  const unsetCount = allGroups.flatMap((g) => g.rows).filter((row) => !hasKey(row)).length;
  const groups = allGroups
    .map((group) => ({ ...group, rows: group.rows.filter(hasKey) }))
    .filter((group) => group.rows.length > 0);

  const tableHead = allPlatforms
    ? '<thead><tr><th class="action">Action</th><th class="key">Win / Linux</th><th class="key">macOS</th></tr></thead>'
    : "";

  const gridHtml =
    groups
      .map((group) => {
        const rows = group.rows
          .map((row) => {
            const keyCells = allPlatforms
              ? `<td class="key">${keysCell(row, false)}</td>
              <td class="key">${keysCell(row, true)}</td>`
              : `<td class="key">${keysCell(row, isMac())}</td>`;
            return `<tr>
              <td class="action">${actionCell(row)}</td>
              ${keyCells}
            </tr>`;
          })
          .join("");

        return `<div class="group">
          <h3>${escapeHtml(group.label)}</h3>
          <table>${tableHead}<tbody>${rows}</tbody></table>
        </div>`;
      })
      .join("") + automationsGroupHtml(automations, sheetPlatforms, tableHead);

  const hasChanged = groups.some((g) => g.rows.some((r) => r.changed));
  const footerNote = hasChanged
    ? '<p class="footer-note">Rows marked <span class="changed">Changed</span> use a shortcut you set</p>'
    : "<p></p>";
  const unsetNote =
    unsetCount > 0
      ? `<p class="unset-note">${unsetShortcutsSentence(unsetCount)} ${SET_UNSET_SHORTCUT_TEXT}</p>`
      : "";

  const date = new Date().toLocaleDateString(resolveUiLocale(), {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>termiHub &mdash; Keyboard Shortcuts</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }

    @page { size: A4 landscape; margin: 12mm 14mm; }

    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 9pt;
      color: #1a1a1a;
      background: #fff;
    }

    header {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      border-bottom: 2px solid #333;
      padding-bottom: 4px;
      margin-bottom: 10px;
    }

    header h1 { font-size: 14pt; font-weight: 700; letter-spacing: -0.3px; }
    header p  { font-size: 8pt; color: #666; }

    .grid {
      display: grid;
      grid-template-columns: repeat(${allPlatforms ? 2 : 3}, 1fr);
      gap: 10px 16px;
    }

    .group h3 {
      font-size: 8pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #555;
      border-bottom: 1px solid #ccc;
      padding-bottom: 2px;
      margin-bottom: 4px;
    }

    table { width: 100%; border-collapse: collapse; }

    td { padding: 1.5px 2px; vertical-align: middle; }

    th { font-size: 7pt; font-weight: 600; color: #777; padding: 0 2px 2px; text-align: left; }
    th.key { text-align: right; }

    td.action { color: #1a1a1a; padding-right: 6px; }
    td.key    { text-align: right; white-space: nowrap; }

    kbd {
      display: inline-block;
      font-family: "SF Mono", "Fira Mono", "Consolas", monospace;
      font-size: 8pt;
      background: #f0f0f0;
      border: 1px solid #bbb;
      border-radius: 3px;
      padding: 0 4px;
      line-height: 1.5;
      color: #222;
    }

    .changed {
      display: inline-block;
      margin-left: 4px;
      padding: 0 4px;
      border: 1px solid #bbb;
      border-radius: 3px;
      font-size: 7pt;
      color: #555;
    }
    .scope, .note, .unset { color: #666; font-size: 7.5pt; }
    .scope { display: block; }

    footer {
      margin-top: 8px;
      border-top: 1px solid #ccc;
      padding-top: 4px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    footer p     { font-size: 7.5pt; color: #888; }

    .unset-note { margin-top: 8px; font-size: 8pt; color: #555; }

    @media print {
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <header>
    <h1>termiHub &mdash; Keyboard Shortcuts</h1>
    <p>Generated ${date}</p>
  </header>

  <div class="grid">${gridHtml}</div>
  ${unsetNote}

  <footer>
    ${footerNote}
    <p>termiHub &mdash; keyboard cheat sheet</p>
  </footer>
</body>
</html>`;
}

/**
 * Save the keyboard shortcut cheat sheet as an HTML file.
 * Opens a native save dialog so the user can choose the location, saves
 * atomically and verified, and ends in the shared saved-file toast or the
 * shared failure toast (#10200). Never rejects.
 *
 * @param platforms - which platforms to list (see {@link CheatSheetPlatforms}).
 * @param options - see {@link CheatSheetOptions}.
 */
export async function exportCheatSheet(
  platforms: CheatSheetPlatforms = "current",
  options: CheatSheetOptions = {}
): Promise<void> {
  try {
    const filePath = await save({
      title: "Save keyboard shortcuts cheat sheet",
      defaultPath: CHEAT_SHEET_FILENAME,
      filters: [{ name: "HTML File", extensions: ["html"] }],
    });
    if (!filePath) return;
    const html = buildCheatSheetHtml(platforms, options);
    await saveExportFile(filePath, html, { private: false, plainText: true });
    toastSavedFile({
      title: `Saved the keyboard shortcuts cheat sheet ${savedFileName(filePath)}`,
      path: filePath,
      testId: "cheat-sheet-saved",
    });
  } catch (err) {
    toast.failure({ title: "Couldn't save the cheat sheet", reason: err });
  }
}
