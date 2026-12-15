/**
 * The test stand-in for the backend's fold of a settings save (#7337).
 *
 * In the app, `save_settings` persists the document and folds it into the
 * `settings` region on the backend; the region diff is what every window
 * renders. The frontend sends nothing to the region after a save. Tests have
 * no backend, so the `invoke` mock from `app/src/test/setup.ts` is wrapped here:
 * when a `save_settings` call succeeds, the saved document is handed to the
 * listener the settings region harness registered
 * (`app/src/test/settingsRegionTestHarness.ts`), which folds it into its region
 * double, before the caller's `await` continues. A rejected save folds
 * nothing, like the backend.
 *
 * It works whatever implementation a test gives the mock (`fakeBackend`,
 * `mockImplementation`, `mockResolvedValue`, none at all), because it wraps
 * the call, not the implementation. A test file that replaces the
 * `@tauri-apps/api/core` mock itself gets no fold.
 *
 * This module must not import anything that imports `@tauri-apps/api/core`:
 * the mock factory loads it.
 */
import type { AppSettings } from "@/types/connection";

/** Told about every settings document a fake `save_settings` accepted. */
export type SavedSettingsListener = (settings: AppSettings) => void;

let listener: SavedSettingsListener | null = null;

/** Register the listener for saved documents; `null` removes it. */
export function setSavedSettingsListener(next: SavedSettingsListener | null): void {
  listener = next;
}

/** Whether `args` are the arguments of a `save_settings` call. */
function savedDocument(command: unknown, args: unknown): AppSettings | null {
  if (command !== "save_settings" || args === null || typeof args !== "object") return null;
  const settings = (args as { settings?: unknown }).settings;
  return settings !== null && typeof settings === "object" ? (settings as AppSettings) : null;
}

/**
 * Wrap the `invoke` mock so a successful `save_settings` is folded. Every
 * other call, and a save while no listener is registered, goes straight
 * through with its result untouched. The mock's own API (`mockImplementation`,
 * `mock.calls`, …) is that of `mock`.
 */
export function foldingInvoke<T extends (...args: never[]) => unknown>(mock: T): T {
  return new Proxy(mock, {
    apply(target, thisArg, args: unknown[]) {
      const result: unknown = Reflect.apply(target, thisArg, args);
      const saved = listener ? savedDocument(args[0], args[1]) : null;
      if (saved === null) return result;
      return Promise.resolve(result).then((value) => {
        listener?.(saved);
        return value;
      });
    },
  });
}

/**
 * Fold a saved document into the settings region double, for a test that
 * replaces the save itself (a mocked `@/services/storage` or `@/services/api`)
 * so the `invoke` mock never sees a `save_settings`.
 */
export function foldSavedSettings(settings: AppSettings): void {
  listener?.(settings);
}

/**
 * A stand-in for `saveSettings` that does what the backend does with a save
 * the region can see: accept the document and fold it. For a mock factory,
 * which cannot import at the top of the file:
 *
 * ```ts
 * saveSettings: vi.fn(async (doc: AppSettings) =>
 *   (await import("@/test/savedSettingsFold")).fakeSaveSettings(doc)
 * ),
 * ```
 */
export function fakeSaveSettings(settings: AppSettings): Promise<void> {
  foldSavedSettings(settings);
  return Promise.resolve();
}
