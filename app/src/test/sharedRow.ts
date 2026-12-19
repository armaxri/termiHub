/**
 * Test helpers for a row on the shared tree row (#8114): what was on the row's
 * lines is its tooltip (the row's accessible description), its one mark says
 * its state, and the steps on are entries of its "…" menu.
 */
import { act } from "react";

const byTestId = (testId: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);

/** The tooltip lines of the row with this test id. */
export function rowTip(rowTestId: string): string[] {
  const row = byTestId(rowTestId);
  if (!row) throw new Error(`no row ${rowTestId}`);
  return (row.getAttribute("aria-description") ?? "").split("\n").filter(Boolean);
}

/** What the one mark of the row with this test id says, if it has one. */
export function rowMark(rowTestId: string): string | null {
  const row = byTestId(rowTestId);
  if (!row) throw new Error(`no row ${rowTestId}`);
  return row.querySelector(".tree-row-mark")?.getAttribute("aria-label") ?? null;
}

/** Open a row's "…" menu by its test id, the way a pointer does. */
export async function openRowMore(moreTestId: string): Promise<string[]> {
  const more = byTestId(moreTestId);
  if (!more) throw new Error(`no menu button ${moreTestId}`);
  act(() => {
    more.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 })
    );
  });
  await act(async () => void (await Promise.resolve()));
  return Array.from(document.querySelectorAll("[role=menuitem]")).map((item) =>
    (item.textContent ?? "").trim()
  );
}

/** Choose an entry of a row's "…" menu: open it unless the entry shows. */
export async function chooseInRowMore(moreTestId: string, itemTestId: string): Promise<void> {
  if (!byTestId(itemTestId)) await openRowMore(moreTestId);
  const item = byTestId(itemTestId);
  if (!item) throw new Error(`no menu entry ${itemTestId}`);
  await act(async () => item.click());
}
