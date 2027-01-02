/**
 * #10272: the serial port picker (the shared `ui/Combobox`) with 30 detected
 * ports at the minimum 800x600 window. Arrowing, paging and jumping down the
 * list keep the highlighted option inside the list's visible box, and the
 * highlighted option is the one marked `aria-selected`. Before, the highlight
 * walked off the bottom edge after about eight options.
 *
 * Run `pnpm exec playwright test -c tests/visual/playwright.config.ts comboboxLongList --workers=1`.
 * The shots land in `test-results/screens/combobox-long-list/`.
 */

import { join } from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "./visualTest";

import { boot, id, settle, store } from "./captureKit";
import type { VisualScenario } from "./harness/mockBackend";
import { SCREENS } from "./surfaces";

/** The connection editor of the active tab (inactive editor tabs are `display: none`). */
const EDITOR = '.connection-editor:not([style*="display: none"])';

const PORTS = Array.from({ length: 30 }, (_, i) => `/dev/ttyUSB${i}`);

const SCENARIO: VisualScenario = {
  builtinTypes: true,
  answers: {
    list_serial_ports: PORTS,
    list_serial_port_infos: PORTS.map((path, i) => ({
      path,
      description: `USB serial adapter ${i}`,
    })),
  },
};

test.use({ viewport: { width: 800, height: 600 } });

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await settle(page);
  const file = join(SCREENS, "combobox-long-list", `${name}.png`);
  await page.screenshot({ path: file, animations: "disabled" });
  await testInfo.attach(name, { path: file, contentType: "image/png" });
}

/** The active option: the one the input's aria-activedescendant names. */
async function activeOption(page: Page, input: Locator): Promise<Locator> {
  const activeId = await input.getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();
  return page.locator(`[id="${activeId}"]`);
}

/** Assert the active option is aria-selected and wholly inside the list's visible box. */
async function expectActiveInView(page: Page, input: Locator, list: Locator): Promise<void> {
  await settle(page);
  const option = await activeOption(page, input);
  await expect(option).toHaveAttribute("aria-selected", "true");
  await expect(list.locator('[role="option"][aria-selected="true"]')).toHaveCount(1);
  // The scrolling box is the popover content around the listbox.
  const box = await list.evaluate((el) => {
    const viewport = el.parentElement as HTMLElement;
    const r = viewport.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  const rect = await option.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom };
  });
  expect(rect.top).toBeGreaterThanOrEqual(box.top - 0.5);
  expect(rect.bottom).toBeLessThanOrEqual(box.bottom + 0.5);
}

test("the serial port picker keeps the highlighted port in view", async ({ page }, testInfo) => {
  await boot(page, SCENARIO, "dark");
  await store(page, "openConnectionEditorTab", "new");
  const editor = page.locator(EDITOR);
  await editor.locator(id("connection-editor-type-select")).click();
  await page.getByRole("option", { name: /^Serial/ }).click();
  const input = editor.locator(id("field-port"));
  await input.waitFor();
  await input.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await input.focus();

  await page.keyboard.press("ArrowDown");
  const list = page.locator(id("field-port-listbox"));
  await expect(list).toBeVisible();
  await expect(list.getByRole("option")).toHaveCount(PORTS.length);

  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowDown");
  await expect(await activeOption(page, input)).toHaveAttribute("data-value", "/dev/ttyUSB20");
  await expectActiveInView(page, input, list);
  await shot(page, testInfo, "arrowed-down-20");

  await page.keyboard.press("End");
  await expect(await activeOption(page, input)).toHaveAttribute("data-value", "/dev/ttyUSB29");
  await expectActiveInView(page, input, list);

  await page.keyboard.press("PageUp");
  await expectActiveInView(page, input, list);

  await page.keyboard.press("Home");
  await expect(await activeOption(page, input)).toHaveAttribute("data-value", "/dev/ttyUSB0");
  await expectActiveInView(page, input, list);

  await page.keyboard.press("PageDown");
  await expectActiveInView(page, input, list);
  await shot(page, testInfo, "paged-down");
});
