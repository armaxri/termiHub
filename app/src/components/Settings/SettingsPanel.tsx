import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  lazy,
  Suspense,
  Fragment,
  useId,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { useEditorSave } from "@/hooks/useEditorSave";
import { isCompactSettingsWidth } from "./settingsCompact";
import { logSettingsShown } from "./settingsShownLog";
import { frontendLog } from "@/utils/frontendLog";
import {
  Accessibility,
  Cable,
  CalendarClock,
  Check,
  Cpu,
  DatabaseBackup,
  FileCode2,
  FileInput,
  FileJson,
  FolderOpen,
  HardDrive,
  History,
  Keyboard,
  KeyRound,
  MessageCircleWarning,
  Monitor,
  Network,
  Palette,
  Puzzle,
  RefreshCw,
  Settings2,
  ShieldCheck,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { currentSettingsView, mirrorSettingsIntent } from "@/store/settingsBridge";
import {
  applySettingsPatch,
  diffSettings,
  patchRemovesField,
  type SettingsPatch,
} from "@/store/settingsPatch";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { useDebouncedCallback } from "@/hooks/useDebounce";
import {
  useCarriedFormDraft,
  useFormDraftProvider,
  useLateCarriedFormDraft,
} from "@/hooks/useFormDraftHandoff";
import {
  changedSecretLabels,
  clearDraftSecrets,
  restoreDraftSecrets,
} from "@/utils/formDraftSecrets";
import { mergeMovedDraft } from "@/utils/mergeFormDraft";
import { Button, toast } from "@/components/ui";
import { applyEffectiveTheme } from "@/services/workspaceSettings";
import { AppSettings } from "@/types/connection";
import { SettingsCategory, CATEGORIES, CATEGORY_GROUPS } from "./settingsRegistry";
import { isChangedFilterQuery, rankMatchingCategories, searchSettings } from "./settingsRegistry";
import { namesSetting, SETTINGS_REGISTRY } from "./settingsRegistry";
import { useSettingsChanges, withChangedFilter } from "./useSettingsChanges";
import { KEYBOARD_PAGE_RESET_HINT, SettingsPageReset } from "./SettingsPageReset";
import { SettingsResetContext, type SettingsResetApi } from "./settingsResetUndo";
import { loadNativePluginsEnabled, useKnownNativePluginsEnabled } from "./nativePluginGateState";
import { ANCHOR_CONTROLS, flashSettingsAnchor } from "./settingsAnchors";
import { changedShortcutActions, searchShortcutActions } from "./shortcutSearch";
import { formatKeyQuery, isKeyQuery } from "@/components/KeyboardShortcuts/shortcutSearch";
import { ShortcutSearchResults } from "./ShortcutSearchResults";
import { SettingsNoResults } from "./SettingsNoResults";
import { AboutSettingsLink } from "./AboutSettingsLink";
import { KeyboardShortcutsLink } from "./KeyboardShortcutsLink";
import { SettingsNav, settingsTabId } from "./SettingsNav";
import { useSettingsNavAttention } from "./useSettingsNavAttention";
import { SettingsSearch } from "./SettingsSearch";
import {
  SETTINGS_FIELD_ATTR,
  SettingsSavedFieldContext,
  settingsFieldIdFor,
  type SettingsSaveAck,
  type SettingsSaveStatus,
} from "./settingsSavedAck";
import {
  SettingsSaveContext,
  type SaveSettings,
  type SharedSettingsSaveOptions,
} from "./settingsSave";
import { GeneralSettings, type SettingsUpdate } from "./GeneralSettings";
import { ConnectionDefaultsSettings } from "./ConnectionDefaultsSettings";
import { SessionSettings } from "./SessionSettings";
import { SafetyPromptSettings } from "./SafetyPromptSettings";
import { EditorOpeningSettings } from "./EditorOpeningSettings";
import { XServerSettings } from "./XServerSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { TerminalSettings } from "./TerminalSettings";
import { AccessibilitySettings } from "./AccessibilitySettings";
import { ExternalFilesSettings } from "./ExternalFilesSettings";
import { MonitoringSettings } from "./MonitoringSettings";
import { KeyboardSettings } from "./KeyboardSettings";
import { SecuritySettings } from "./SecuritySettings";
import { TrustedHostsSettings } from "./TrustedHostsSettings";
import { LocalProgramsSettings } from "./LocalProgramsSettings";
import { SerialPortSettings } from "./SerialPortSettings";
import { ShellIntegrationSettings } from "./ShellIntegrationSettings";
import { PortableModeSettings } from "./PortableModeSettings";
import { BackupRestoreSettings } from "./BackupRestoreSettings";
import { StoredDataSettings } from "./StoredDataSettings";
import { ImportMigrationSettings } from "./ImportMigrationSettings";
import { SchedulesSettings } from "./SchedulesSettings";
import { PluginSettingsSection } from "./PluginSettingsSection";
import { FrontendPluginGateSettings } from "./FrontendPluginGateSettings";
import { PluginUpdateCheckSettings } from "./PluginUpdateCheckSettings";
import { PluginCatalogSettings } from "./PluginCatalogSettings";
import { NativePluginGateSettings } from "./NativePluginGateSettings";
import { TrustedPublishersSettings } from "./TrustedPublishersSettings";
import { UpdateSettings } from "./UpdateSettings";
import { useExperimentalFeatures } from "@/hooks/useExperimentalFeatures";
import { ICON_SIZE } from "@/components/ui/iconSize";
import "./SettingsPanel.css";
import { clock } from "@/utils/clock";
import { isMac } from "@/utils/platform";
import { scrollIntoViewRespectingMotion } from "@/utils/reduceMotion";
import { announce } from "@/services/announcer";
import {
  SETTINGS_SEARCH_ANNOUNCE_DELAY_MS,
  SETTINGS_SEARCH_ANNOUNCE_KEY,
  isSettingsFindKey,
  settingsSearchAnnouncement,
} from "./settingsSearchA11y";

/**
 * The Editor settings category (file types, language packages, custom grammars)
 * is code-split out of the main bundle: it is the only Settings
 * category that pulls in Monaco / Shiki. Loading it lazily keeps that machinery
 * out of the eager Settings/entry chunk — it is fetched only when the user opens
 * the Editor category (or searches for an editor setting).
 */
const EditorSettingsSection = lazy(() =>
  import("./EditorSettingsSection").then((m) => ({ default: m.EditorSettingsSection }))
);

const SETTINGS_ICONS: Record<SettingsCategory, LucideIcon> = {
  general: Settings2,
  "connection-defaults": Network,
  appearance: Palette,
  terminal: MEANING_ICONS.terminal,
  serial: Cable,
  accessibility: Accessibility,
  "shell-integration": FolderOpen,
  keyboard: Keyboard,
  sessions: History,
  "safety-prompts": MessageCircleWarning,
  "x-server": Monitor,
  security: KeyRound,
  "trusted-hosts": ShieldCheck,
  "external-files": FileJson,
  monitoring: MEANING_ICONS.hostStats,
  editor: FileCode2,
  plugins: Puzzle,
  backup: DatabaseBackup,
  import: FileInput,
  schedules: CalendarClock,
  "local-programs": Cpu,
  portable: HardDrive,
  updates: RefreshCw,
};

const SAVE_DEBOUNCE_MS = 300;
const SAVED_ACK_MS = 1500;
/** "Not saved" stays longer than "Saved": it is news the user has to act on. */
const NOT_SAVED_ACK_MS = 6000;

/** The {@link SettingsField} wrapper with id `fieldId` inside `content`, if shown. */
function findSettingsField(content: HTMLElement | null, fieldId: string): Element | null {
  if (!content) return null;
  return (
    Array.from(content.querySelectorAll(`[${SETTINGS_FIELD_ATTR}]`)).find(
      (el) => el.getAttribute(SETTINGS_FIELD_ATTR) === fieldId
    ) ?? null
  );
}

/**
 * The visible name of the setting a save carries, for its failure toast
 * (#7135): the edited field's label when the save changed one setting, else
 * nothing (the toast then says "settings").
 */
function settingNameFor(
  content: HTMLElement | null,
  fieldId: string | null,
  patch: SettingsPatch
): string | undefined {
  if (fieldId === null || Object.keys(patch).length !== 1) return undefined;
  const label = findSettingsField(content, fieldId)?.querySelector(".settings-form__label");
  return label?.textContent?.trim() || undefined;
}

interface SettingsPanelProps {
  tabId: string;
  isVisible: boolean;
}

/** The Plugins page's install controls, one block in search (#8451). */
const PLUGIN_CATALOG_FIELDS = [
  "pluginBrowse",
  "pluginInstallFromFile",
  "pluginInstallFromUrl",
  "pluginIndexUrl",
];

/** Whether a block shows: always outside a search, else when one of `ids` matched. */
function anyField(fields: Set<string> | undefined, ids: readonly string[]): boolean {
  return !fields || ids.some((id) => fields.has(id));
}

/** `fields` less `id`; undefined (no search) stays undefined. */
function withoutField(fields: Set<string> | undefined, id: string): Set<string> | undefined {
  if (!fields) return undefined;
  const next = new Set(fields);
  next.delete(id);
  return next;
}

/**
 * Two-panel settings layout with grouped category navigation and search.
 * Auto-save feedback shows beside the edited field (#5562). Version and build
 * info live once, in Updates (and the About dialog), not in a per-page footer
 * (#5561).
 */
export function SettingsPanel({ tabId, isVisible }: SettingsPanelProps) {
  const settings = useProjectedSettings();
  // Gates settings that belong to experimental connection types (RDP, #5365).
  const experimental = useExperimentalFeatures();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const setEditorDirty = useAppStore((s) => s.setEditorDirty);
  const pendingCloseRequest = useAppStore((s) => s.pendingCloseRequest);
  const setPendingCloseRequest = useAppStore((s) => s.setPendingCloseRequest);
  const closeTab = useAppStore((s) => s.closeTab);
  const pendingSettingsCategory = useAppStore((s) => s.pendingSettingsCategory);
  const pendingSettingsPluginId = useAppStore((s) => s.pendingSettingsPluginId);
  const pendingSettingsSection = useAppStore((s) => s.pendingSettingsSection);
  const pendingSettingsSearch = useAppStore((s) => s.pendingSettingsSearch);
  const pendingSettingsFocusSearch = useAppStore((s) => s.pendingSettingsFocusSearch);
  const pendingSettingsChangedShortcuts = useAppStore((s) => s.pendingSettingsChangedShortcuts);
  const pendingSettingsShortcutSearch = useAppStore((s) => s.pendingSettingsShortcutSearch);
  const pendingSettingsBrowsePlugins = useAppStore((s) => s.pendingSettingsBrowsePlugins);

  const [activeCategory, setActiveCategory] = useState<SettingsCategory>("general");
  const [focusPluginId, setFocusPluginId] = useState<string | null>(null);
  // A `data-settings-anchor` to scroll to once its category has rendered (#6476).
  const [focusSection, setFocusSection] = useState<string | null>(null);
  // A "Browse plugins…" open, waiting for the plugin catalog to load the index (#9848).
  const [browsePluginsRequested, setBrowsePluginsRequested] = useState(false);
  const handleAutoBrowseDone = useCallback(() => setBrowsePluginsRequested(false), []);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  // Set when Settings was opened without a deep link: the search takes focus
  // once the panel shows (#7174).
  const [focusSearchRequested, setFocusSearchRequested] = useState(false);
  // A shortcut search to fill in on the Keyboard page, set by a shortcut
  // result of the Settings search (#7139) and cleared once the page applied it.
  const [shortcutQueryRequest, setShortcutQueryRequest] = useState<{
    text: string;
    action?: string;
    changedOnly?: boolean;
    unsetOnly?: boolean;
  } | null>(null);
  const clearShortcutQueryRequest = useCallback(() => setShortcutQueryRequest(null), []);
  const openCommandPaletteWithQuery = useAppStore((s) => s.openCommandPaletteWithQuery);
  const [isCompact, setIsCompact] = useState(false);
  // How the last acknowledged save ended, while its acknowledgment shows:
  // "Saved", or "Not saved" when it failed and the edit was put back (#7135).
  const [saveAck, setSaveAck] = useState<SettingsSaveStatus | null>(null);
  // The SettingsField that shows the "Saved" tick, or null when the edit came
  // from a control outside any field: then the panel's own pill shows it.
  const [savedFieldId, setSavedFieldId] = useState<string | null>(null);
  const saveAckValue = useMemo<SettingsSaveAck | null>(
    () => (saveAck && savedFieldId !== null ? { fieldId: savedFieldId, status: saveAck } : null),
    [saveAck, savedFieldId]
  );
  // Where the pill sits when no field owns the edit: the top of the visible
  // part of the scrolled content column.
  const [ackTop, setAckTop] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // The content is the tab panel of the category nav (#6598).
  const panelId = useId();
  const navAttention = useSettingsNavAttention();
  // The field the user last pointed at or typed into, and the field whose edit
  // the pending debounced save carries (captured when the change happens, so a
  // click elsewhere during the debounce never moves the acknowledgment).
  const interactedFieldRef = useRef<string | null>(null);
  const pendingFieldRef = useRef<string | null>(null);
  // The latest not-yet-persisted edit (the base a functional updater resolves
  // against). Set exactly while a debounced save is pending.
  const pendingSettingsRef = useRef<AppSettings | null>(null);
  // The fields the pending edits changed (#7034). The save re-applies only these
  // to the freshest document, so a setting saved elsewhere meanwhile (the
  // local-programs switch right after experimental features) is not put back.
  const pendingPatchRef = useRef<SettingsPatch | null>(null);
  const ackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // False once the panel has unmounted, so a save that finishes later (a flush
  // on close) does not touch its state.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // The last-persisted document — the dirty-tracking baseline. Since the settings
  // slice was removed from `appStore` (#2404), the panel owns this baseline locally
  // rather than reading a removed `savedSettings` field: the projected view is the
  // optimistic/live document (updated on every edit), so it cannot double as the
  // "clean" reference. Seeded from the projection and re-pinned on each persisted
  // save; an external region change that lands while the tab is clean updates it
  // (via the effect below), but one that lands mid-edit does not (so the tab stays
  // dirty).
  const savedSettingsRef = useRef<AppSettings>(settings);
  const dirtyRef = useRef(false);
  // The projected settings as of the last render, for merging a moved draft.
  // A change handler resolves against `currentSettingsView()` plus the pending
  // edits instead, so back-to-back edits compose (#2680) and none is built from
  // a document older than another save (#7034).
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;

  // Keep the persisted baseline current with external region updates (e.g. a
  // startup load or a skipUpdate refresh) — but only while the tab is clean, so an
  // external change during an edit never silently shifts the dirty baseline.
  useEffect(() => {
    if (!dirtyRef.current) savedSettingsRef.current = settings;
  }, [settings]);

  // The durable "settings view shown" line, once per show (#6152).
  useEffect(() => {
    if (isVisible) logSettingsShown();
  }, [isVisible]);

  /**
   * Briefly surface how a debounced auto-save ended, once it has finished, then
   * fade it out: "Saved" when it persisted, "Not saved" when it failed (#7135).
   * It shows beside the label of the field that was edited (#5562); an edit
   * from a control outside any field shows it at the top of the visible
   * content column instead. The live region announces it either way.
   */
  const acknowledgeSave = useCallback((fieldId: string | null, status: SettingsSaveStatus) => {
    if (!mountedRef.current) return;
    const content = contentRef.current;
    const fieldShown = fieldId !== null && findSettingsField(content, fieldId) !== null;
    setSavedFieldId(fieldShown ? fieldId : null);
    setAckTop(content?.scrollTop ?? 0);
    setSaveAck(status);
    if (ackTimerRef.current) clock.clearTimeout(ackTimerRef.current);
    ackTimerRef.current = clock.setTimeout(
      () => {
        ackTimerRef.current = null;
        setSaveAck(null);
        setSavedFieldId(null);
      },
      status === "saved" ? SAVED_ACK_MS : NOT_SAVED_ACK_MS
    );
  }, []);

  /**
   * Put the fields of a failed save back to the stored document (#7135), so the
   * screen matches what is on disk. A field edited again since keeps its newer
   * value: that edit has its own save coming.
   */
  const revertFailedSave = useCallback((failed: SettingsPatch, stored: AppSettings) => {
    const pendingEdit = pendingPatchRef.current ?? {};
    const storedRecord = stored as unknown as Record<string, unknown>;
    const revert: Record<string, unknown> = {};
    for (const key of Object.keys(failed)) {
      if (!(key in pendingEdit)) revert[key] = storedRecord[key];
    }
    const patch = revert as SettingsPatch;
    if (Object.keys(patch).length === 0) return;
    savedSettingsRef.current = applySettingsPatch(savedSettingsRef.current, patch);
    const view = currentSettingsView();
    const reverted = applySettingsPatch(view, patch);
    if (patchRemovesField(patch)) {
      mirrorSettingsIntent("settings.replace", { settings: reverted });
    } else {
      mirrorSettingsIntent("settings.patch", { patch });
    }
    if (reverted.theme !== view.theme) applyEffectiveTheme(reverted);
  }, []);

  /**
   * Save the fields `patch` changed on top of the freshest document. A failure
   * puts them back to `stored` and offers a Retry that saves them again
   * (#7135). `acknowledge` shows "Saved" / "Not saved" on `fieldId` once the
   * save has finished; a flush on close skips it. `extra` names the setting
   * or replaces the Retry for a control that saves through
   * {@link saveSettingsNow}. Resolves whether it saved.
   */
  const savePatch = useCallback(
    (
      patch: SettingsPatch,
      stored: AppSettings,
      fieldId: string | null,
      acknowledge: boolean,
      extra: SharedSettingsSaveOptions = {}
    ): Promise<boolean> => {
      let failed = false;
      const retry =
        extra.retry ??
        (() => {
          void savePatch(patch, stored, fieldId, true, extra).then((saved) => {
            // The retried value is stored now: it is the clean baseline.
            if (saved) {
              savedSettingsRef.current = applySettingsPatch(savedSettingsRef.current, patch);
            }
          });
        });
      return updateSettingsWith((latest) => applySettingsPatch(latest, patch), {
        setting: extra.setting ?? settingNameFor(contentRef.current, fieldId, patch),
        retry,
        onFailed: (err) => {
          failed = true;
          revertFailedSave(patch, stored);
          extra.onFailed?.(err);
        },
      }).then(() => {
        if (acknowledge) acknowledgeSave(fieldId, failed ? "failed" : "saved");
        return !failed;
      });
    },
    [updateSettingsWith, revertFailedSave, acknowledgeSave]
  );

  /**
   * Persist the pending edits. The persisted document is region-authoritative
   * (#2404): the save persists and folds it into the region. Pin the local
   * baseline so a later edit's dirty check compares against what we persist; a
   * failed save puts the baseline (and the screen) back (#7135).
   */
  const persistSettings = useCallback(
    (toSave: AppSettings, acknowledge = false) => {
      const stored = savedSettingsRef.current;
      const patch = pendingPatchRef.current ?? diffSettings(stored, toSave);
      const fieldId = pendingFieldRef.current;
      pendingSettingsRef.current = null;
      pendingPatchRef.current = null;
      savedSettingsRef.current = toSave;
      dirtyRef.current = false;
      void savePatch(patch, stored, fieldId, acknowledge);
    },
    [savePatch]
  );

  /**
   * The shared save of a control that saves at once rather than after the
   * debounce (#9431): a switch with a side effect, a list edit, a select. It
   * shows the edit at once, saves only the fields it changed on top of the
   * freshest document, and acknowledges it beside its field like any other
   * edit; a failure puts the field back and offers Retry (#7135).
   */
  const saveSettingsNow = useCallback<SaveSettings>(
    (update, options = {}) => {
      const fieldId =
        settingsFieldIdFor(document.activeElement, contentRef.current) ??
        interactedFieldRef.current;
      // The pending edits are on screen already: build on them, save only this change.
      const base = applySettingsPatch(currentSettingsView(), pendingPatchRef.current ?? {});
      const next = update(base);
      const patch = diffSettings(base, next);
      if (Object.keys(patch).length === 0) return Promise.resolve(true);
      if (patchRemovesField(patch)) {
        mirrorSettingsIntent("settings.replace", { settings: next });
      } else {
        mirrorSettingsIntent("settings.patch", { patch });
      }
      return savePatch(patch, base, fieldId, true, options).then((saved) => {
        if (saved) savedSettingsRef.current = applySettingsPatch(savedSettingsRef.current, patch);
        return saved;
      });
    },
    [savePatch]
  );

  // Debounced auto-save. A normal fire persists, clears the tab's dirty flag and,
  // once the save has finished, shows whether it was saved (#7135). An early
  // run — a close request, or the panel unmounting (`flushOnUnmount`) — persists
  // the last <=300ms of edits via `onFlush` but deliberately does *neither* side
  // effect: flushing must not write the dirty flag to the store or arm a new ack
  // timer during unmount (the close-request path clears the dirty flag itself).
  const debouncedSave = useDebouncedCallback(
    (toSave: AppSettings) => {
      persistSettings(toSave, true);
      setEditorDirty(tabId, false);
    },
    SAVE_DEBOUNCE_MS,
    { onFlush: (toSave: AppSettings) => persistSettings(toSave), flushOnUnmount: true }
  );

  /** Track the field the user is working in (see {@link acknowledgeSave}). */
  const rememberInteractedField = useCallback((event: SyntheticEvent) => {
    const id = settingsFieldIdFor(event.target, contentRef.current);
    if (id !== undefined) interactedFieldRef.current = id;
  }, []);

  /**
   * Cancel any pending debounced save and persist it immediately, so the last
   * <=300ms of edits aren't lost when the tab closes.
   */
  const flushPendingSave = debouncedSave.flush;

  // ResizeObserver for compact mode
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setIsCompact(isCompactSettingsWidth(entry.contentRect.width));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Choosing a page ends a search: the page is what was asked for (#5860).
  const handleCategoryChange = useCallback((category: SettingsCategory) => {
    setActiveCategory(category);
    setSearchQuery("");
  }, []);

  // Consume a one-shot deep-link target set by openSettingsTab (#2000): switch to
  // the requested category and, for Plugins, remember which plugin to focus.
  // Clearing the store fields prevents re-applying on the next unrelated open.
  useEffect(() => {
    if (
      !pendingSettingsCategory &&
      !pendingSettingsPluginId &&
      !pendingSettingsSection &&
      pendingSettingsSearch === null &&
      !pendingSettingsFocusSearch &&
      !pendingSettingsChangedShortcuts &&
      pendingSettingsShortcutSearch === null &&
      !pendingSettingsBrowsePlugins
    ) {
      return;
    }
    if (pendingSettingsCategory) {
      setActiveCategory(pendingSettingsCategory as SettingsCategory);
    }
    if (pendingSettingsPluginId) {
      setFocusPluginId(pendingSettingsPluginId);
    }
    if (pendingSettingsSection) {
      // A section link names a part of a page: end any search so it shows.
      setSearchQuery("");
      setFocusSection(pendingSettingsSection);
    }
    // A search from elsewhere (the command palette, #6675) fills the box.
    if (pendingSettingsSearch !== null) setSearchQuery(pendingSettingsSearch);
    // No deep link (Cmd/Ctrl+, or the palette): focus the search (#7174).
    if (pendingSettingsFocusSearch) setFocusSearchRequested(true);
    // The Keyboard page with only the changed shortcuts, e.g. from the
    // restored-shortcuts notice (#8988).
    if (pendingSettingsChangedShortcuts) {
      setActiveCategory("keyboard");
      setSearchQuery("");
      setShortcutQueryRequest({ text: "", changedOnly: true });
    }
    // The Keyboard page with its shortcut search filled in, e.g. from the
    // shortcuts overlay's "Edit shortcuts…" (#9143).
    if (pendingSettingsShortcutSearch !== null) {
      setActiveCategory("keyboard");
      setSearchQuery("");
      setShortcutQueryRequest(pendingSettingsShortcutSearch);
    }
    // "Browse plugins…" loads the plugin index on arrival (#9848). Held until
    // the catalog has started it, so it is one request, not one per visit.
    if (pendingSettingsBrowsePlugins) setBrowsePluginsRequested(true);
    useAppStore.setState({
      pendingSettingsCategory: null,
      pendingSettingsPluginId: null,
      pendingSettingsSection: null,
      pendingSettingsSearch: null,
      pendingSettingsFocusSearch: false,
      pendingSettingsChangedShortcuts: false,
      pendingSettingsShortcutSearch: null,
      pendingSettingsBrowsePlugins: false,
    });
  }, [
    pendingSettingsCategory,
    pendingSettingsPluginId,
    pendingSettingsSection,
    pendingSettingsSearch,
    pendingSettingsFocusSearch,
    pendingSettingsChangedShortcuts,
    pendingSettingsShortcutSearch,
    pendingSettingsBrowsePlugins,
  ]);

  // Put focus in the search once the panel shows (a hidden panel cannot take it).
  useEffect(() => {
    if (!focusSearchRequested || !isVisible) return;
    searchInputRef.current?.focus({ preventScroll: true });
    setFocusSearchRequested(false);
  }, [focusSearchRequested, isVisible]);

  // Cmd/Ctrl+F anywhere in Settings focuses and selects the search (#7174).
  // Bound here, not as a global shortcut, so a terminal keeps its own find key;
  // the shortcut recorder captures keys before they reach this handler.
  useEffect(() => {
    const panel = containerRef.current;
    if (!panel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSettingsFindKey(e, isMac())) return;
      const input = searchInputRef.current;
      if (!input) return;
      e.preventDefault();
      // Keep the global shortcut handler (window) from also seeing the key.
      e.stopPropagation();
      input.focus();
      input.select();
    };
    panel.addEventListener("keydown", onKeyDown);
    return () => panel.removeEventListener("keydown", onKeyDown);
  }, []);

  // Scroll a deep-linked section into view once its category has rendered
  // (#6476: the Plugins view's "Browse plugins…" lands on Browse plugins).
  useEffect(() => {
    if (!focusSection) return;
    const anchors = contentRef.current?.querySelectorAll<HTMLElement>("[data-settings-anchor]");
    const el = Array.from(anchors ?? []).find((a) => a.dataset.settingsAnchor === focusSection);
    if (!el) return;
    scrollIntoViewRespectingMotion(el, { block: "start" });
    // A focusable section (tabIndex -1) also takes focus, so keyboard and
    // screen-reader users continue from it (#6581).
    if (el.hasAttribute("tabindex")) el.focus({ preventScroll: true });
    // A field anchor focuses its control (#6757: Settings ▸ General ▸ Default shell),
    // or itself when the anchor is the control, such as a button (#8736).
    else if (el.dataset.settingsAnchorFocus === "control") {
      const control = el.matches(ANCHOR_CONTROLS)
        ? el
        : el.querySelector<HTMLElement>(ANCHOR_CONTROLS);
      control?.focus({ preventScroll: true });
    }
    flashSettingsAnchor(el);
    setFocusSection(null);
  }, [focusSection, activeCategory]);

  // Debounced save for General/Appearance/Terminal settings. Accepts either a full
  // replacement document or a functional updater `(prev) => next` (#2680): the
  // updater is resolved against the latest state — the pending (not-yet-persisted)
  // edit if there is one, else the freshest projected view — so rapid successive
  // edits compose instead of each rebuilding from a stale snapshot.
  const handleSettingsChange = useCallback(
    (update: SettingsUpdate) => {
      // The freshest document with the pending edits on top (#7034): never a
      // document captured at an earlier edit, which may predate another save.
      const base = applySettingsPatch(currentSettingsView(), pendingPatchRef.current ?? {});
      const newSettings = typeof update === "function" ? update(base) : update;
      const patch = { ...pendingPatchRef.current, ...diffSettings(base, newSettings) };

      // Remember which field this edit came from, for the "Saved" tick (#5562):
      // the focused field, else the one last pointed at (a select's options
      // render outside the panel, but focus returns to its trigger).
      pendingFieldRef.current =
        settingsFieldIdFor(document.activeElement, contentRef.current) ??
        interactedFieldRef.current;

      // Apply theme immediately so the user sees the change without waiting
      // for the debounced save (which would compare against already-updated state).
      if (newSettings.theme !== base.theme) {
        applyEffectiveTheme(newSettings);
      }

      debouncedSave.cancel();

      // Optimistically reflect the edit into the authoritative region so the UI
      // (which renders from `useProjectedSettings`, #2404) updates instantly — the
      // debounced `updateSettings` below persists it. This is the region-era
      // replacement for the removed local `appStore.settings` optimistic write.
      // Only the edited fields, so a save in flight from elsewhere is kept; a
      // removed field needs the whole document (a patch cannot remove one).
      if (patchRemovesField(patch)) {
        mirrorSettingsIntent("settings.replace", { settings: newSettings });
      } else {
        mirrorSettingsIntent("settings.patch", { patch });
      }

      // Only dirty if the new value actually differs from the last persisted state.
      // Compare against the locally-tracked persisted baseline, not the projected
      // view — the optimistic write above just made the projection equal to
      // `newSettings`, so it can no longer serve as the "clean" reference.
      const isDirty = JSON.stringify(newSettings) !== JSON.stringify(savedSettingsRef.current);
      dirtyRef.current = isDirty;

      if (isDirty) {
        pendingSettingsRef.current = newSettings;
        pendingPatchRef.current = patch;
        setEditorDirty(tabId, true);
        debouncedSave(newSettings);
      } else {
        pendingSettingsRef.current = null;
        pendingPatchRef.current = null;
        setEditorDirty(tabId, false);
      }
    },
    [tabId, setEditorDirty, debouncedSave]
  );

  // Hand the unsaved settings to "Move tabs" on window close (#4758), so a
  // pending edit no longer blocks the move. Only while a debounced save is
  // pending: once it has run the panel is clean and moves as a plain tab. Any
  // secret-named string is cleared, as for the form editors (#4500), and only
  // the secrets that differ from the saved document are named in the dialog.
  useFormDraftProvider(tabId, () => {
    const pending = pendingSettingsRef.current;
    if (!pending || !dirtyRef.current) return null;
    const { values } = clearDraftSecrets(pending);
    const cleared = changedSecretLabels(pending, savedSettingsRef.current);
    return {
      kind: "settings",
      values: values as unknown as Record<string, unknown>,
      ...(cleared.length > 0 ? { clearedSecrets: cleared } : {}),
    };
  });

  // Pending settings carried in from another window by "Move tabs" (#4758):
  // apply them as an edit made here, so the panel is dirty and auto-saves them
  // as the source window would have. A secret cleared for the move keeps this
  // window's saved value rather than saving an empty one over it. Applied once.
  const carriedDraft = useCarriedFormDraft<AppSettings>(tabId, "settings");
  const carriedAppliedRef = useRef(false);
  useEffect(() => {
    if (!carriedDraft || carriedAppliedRef.current) return;
    carriedAppliedRef.current = true;
    handleSettingsChange(restoreDraftSecrets(carriedDraft, savedSettingsRef.current));
  }, [carriedDraft, handleSettingsChange]);

  // Pending settings moved in from another window while this panel is already
  // open (#4760): the destination window keeps its one Settings tab, and the
  // moved values are merged into it instead of opening a second one. The merge
  // is per field against the saved document: a moved change applies where this
  // panel has not changed the field; where both changed it differently, this
  // panel's value stays and the user is told which moved values were not
  // applied. Secrets follow the move rules: a secret cleared for the move keeps
  // the saved value, so it never replaces a secret saved or typed here.
  useLateCarriedFormDraft<AppSettings>(tabId, "settings", (moved) => {
    const base = savedSettingsRef.current;
    const local = pendingSettingsRef.current ?? settingsRef.current;
    const { values, conflicts } = mergeMovedDraft(local, restoreDraftSecrets(moved, base), base);
    handleSettingsChange(values);
    if (conflicts.length > 0) {
      // toast-policy: explains-outcome — says which values were kept against the moved Settings
      toast.info(
        `Kept this window's unsaved ${conflicts.length === 1 ? "value" : "values"} for ` +
          `${conflicts.join(", ")}; the moved Settings changed ` +
          `${conflicts.length === 1 ? "it" : "them"} too.`
      );
    }
  });

  // A bulk close dialog's Save (#9148) writes what is still pending, as a
  // single close does.
  useEditorSave(tabId, async () => {
    flushPendingSave();
    setEditorDirty(tabId, false);
    return { saved: true };
  });

  // Settings auto-save, so a close request never needs a confirmation dialog.
  // Flush any pending debounced write (so the last <=300ms of edits aren't lost)
  // and close the tab directly.
  useEffect(() => {
    if (pendingCloseRequest?.tabId !== tabId) return;
    frontendLog("settings_panel", `close request for tabId=${tabId} — flush and close`);

    flushPendingSave();
    setEditorDirty(tabId, false);
    const req = pendingCloseRequest;
    setPendingCloseRequest(null);
    closeTab(req.tabId, req.panelId);
  }, [
    pendingCloseRequest,
    tabId,
    flushPendingSave,
    setEditorDirty,
    setPendingCloseRequest,
    closeTab,
  ]);

  // Clear the ack timer on unmount. (The pending debounced save is flushed on
  // unmount by `useDebouncedCallback`'s `flushOnUnmount`.)
  useEffect(() => {
    return () => {
      if (ackTimerRef.current) {
        clock.clearTimeout(ackTimerRef.current);
        ackTimerRef.current = null;
      }
    };
  }, []);

  // Search filtering
  const isSearchActive = searchQuery.trim().length > 0;
  // "changed" lists only the settings that show "Reset to default" (#7920).
  const changedOnly = isChangedFilterQuery(searchQuery);
  // The native-plugin switch lives outside the settings document (#8402): load
  // it for the filter, and recompute the filter when it changes.
  // The Changed chip counts it too (#8912), so load it once Settings shows.
  const nativePluginsEnabled = useKnownNativePluginsEnabled();
  useEffect(() => {
    if (isVisible || changedOnly) void loadNativePluginsEnabled();
  }, [isVisible, changedOnly]);
  const changes = useSettingsChanges(settings, experimental, activeCategory, nativePluginsEnabled);
  const changedIds = changes.changedIds;
  const searchOptions = useMemo(
    () => ({ experimental, changedIds: changedOnly ? changedIds : undefined }),
    [experimental, changedOnly, changedIds]
  );
  // Best match first (#8404), so the result the query names is on top.
  const rankedCategories = useMemo(
    () => (isSearchActive ? rankMatchingCategories(searchQuery, searchOptions) : undefined),
    [isSearchActive, searchQuery, searchOptions]
  );
  const settingCategories = useMemo(
    () => (rankedCategories ? new Set(rankedCategories) : undefined),
    [rankedCategories]
  );
  // Shortcut actions the search names, listed as results of their own (#7139).
  // The changed filter lists the changed shortcuts (#8912). Not memoized: the
  // overrides live in the keybindings service, and editing one saves the
  // settings, which renders the panel again.
  const shortcutResults = !isSearchActive
    ? []
    : changedOnly
      ? changedShortcutActions(searchQuery, { experimental })
      : searchShortcutActions(searchQuery, { experimental });
  // A search that reads as keys is offered on the Keyboard page, which finds
  // shortcuts by key; this search finds them by name only (#9143).
  const keyQuery =
    isSearchActive && !changedOnly && isKeyQuery(searchQuery) ? formatKeyQuery(searchQuery) : null;
  // The nav marks Keyboard when only its shortcuts match.
  const highlightedCategories =
    !settingCategories || (shortcutResults.length === 0 && !keyQuery)
      ? settingCategories
      : new Set<SettingsCategory>([...settingCategories, "keyboard"]);

  // Open Settings ▸ Keyboard with its shortcut search set to `text` (#7139),
  // landing on `action`'s row when one is given (#8913).
  const openShortcuts = useCallback((text: string, action?: string) => {
    setActiveCategory("keyboard");
    setSearchQuery("");
    setShortcutQueryRequest({ text, action });
  }, []);
  const clearSearch = useCallback(() => setSearchQuery(""), []);
  const toggleChanged = useCallback(
    (on: boolean) => setSearchQuery((query) => withChangedFilter(query, on)),
    []
  );
  const showChanged = useCallback(() => setSearchQuery(withChangedFilter("", true)), []);
  // Undo of a reset (#8912): read the document with the pending edits, and put
  // fields back through the same save as any edit.
  const resetApi = useMemo<SettingsResetApi>(
    () => ({
      snapshot: () => applySettingsPatch(currentSettingsView(), pendingPatchRef.current ?? {}),
      restore: (patch) => handleSettingsChange((prev) => applySettingsPatch(prev, patch)),
    }),
    [handleSettingsChange]
  );
  // "Reset this page" goes away once used: focus returns to the page's nav tab.
  const focusActiveTab = useCallback(() => {
    document.getElementById(settingsTabId(panelId, activeCategory))?.focus();
  }, [panelId, activeCategory]);
  // The palette opens with the search typed in (#9223), not empty.
  const openPalette = useCallback(
    () => openCommandPaletteWithQuery(searchQuery.trim()),
    [openCommandPaletteWithQuery, searchQuery]
  );
  const visibleFields = useMemo(() => {
    if (!isSearchActive) return undefined;
    // Rows found only in their description drop out while others match better (#8451).
    const matched = searchSettings(searchQuery, searchOptions);
    return new Set(matched.map((s) => s.id));
  }, [isSearchActive, searchQuery, searchOptions]);
  // The shortcut table shows in full only when the search names it (#8451);
  // "reset" mentions it through "reset shortcuts" and gets a way there instead.
  const shortcutTableNamed = useMemo(() => {
    const keybindings = SETTINGS_REGISTRY.find((s) => s.id === "keybindings");
    return !isSearchActive || (keybindings !== undefined && namesSetting(keybindings, searchQuery));
  }, [isSearchActive, searchQuery]);

  // Announce how many settings and shortcuts match once typing rests (#7174):
  // the results replace the page silently otherwise.
  const matchedSettingsCount = visibleFields?.size ?? 0;
  useEffect(() => {
    if (!isVisible || !isSearchActive) return;
    const message = settingsSearchAnnouncement(
      searchQuery,
      matchedSettingsCount,
      shortcutResults.length
    );
    const timer = clock.setTimeout(
      () => announce(message, "polite", { key: SETTINGS_SEARCH_ANNOUNCE_KEY }),
      SETTINGS_SEARCH_ANNOUNCE_DELAY_MS
    );
    return () => clock.clearTimeout(timer);
  }, [isVisible, isSearchActive, searchQuery, matchedSettingsCount, shortcutResults.length]);

  /**
   * Every settings section, keyed by its category. This single table drives both
   * the category view (`visibleFields` undefined → the whole section) and search
   * mode (each category with a matching registry entry, gated to the matched
   * fields), so a section registered here is searchable automatically — the
   * `Record` type makes a category without a section a compile error (#3308).
   */
  const sections: Record<SettingsCategory, (fields?: Set<string>) => ReactNode> = {
    general: (fields) => (
      <GeneralSettings settings={settings} onChange={handleSettingsChange} visibleFields={fields} />
    ),
    "connection-defaults": (fields) => (
      <ConnectionDefaultsSettings
        settings={settings}
        onChange={handleSettingsChange}
        visibleFields={fields}
      />
    ),
    appearance: (fields) => (
      <AppearanceSettings
        settings={settings}
        onChange={handleSettingsChange}
        visibleFields={fields}
      />
    ),
    terminal: (fields) => (
      <TerminalSettings
        settings={settings}
        onChange={handleSettingsChange}
        visibleFields={fields}
      />
    ),
    serial: (fields) => <SerialPortSettings visibleFields={fields} />,
    accessibility: (fields) => (
      <AccessibilitySettings
        settings={settings}
        onChange={handleSettingsChange}
        visibleFields={fields}
      />
    ),
    "shell-integration": () => <ShellIntegrationSettings />,
    keyboard: (fields) => {
      const tableLink = fields?.has("keybindings") === true && !shortcutTableNamed;
      return (
        <>
          <KeyboardSettings
            visibleFields={tableLink ? withoutField(fields, "keybindings") : fields}
            requestedQuery={shortcutQueryRequest?.text ?? null}
            requestedAction={shortcutQueryRequest?.action ?? null}
            requestedChangedOnly={shortcutQueryRequest?.changedOnly === true}
            requestedUnsetOnly={shortcutQueryRequest?.unsetOnly === true}
            onRequestedQueryApplied={clearShortcutQueryRequest}
          />
          {tableLink && <KeyboardShortcutsLink onOpen={() => handleCategoryChange("keyboard")} />}
        </>
      );
    },
    sessions: (fields) => (
      <SessionSettings settings={settings} onChange={handleSettingsChange} visibleFields={fields} />
    ),
    "safety-prompts": (fields) => (
      <SafetyPromptSettings
        settings={settings}
        onChange={handleSettingsChange}
        visibleFields={fields}
      />
    ),
    "x-server": (fields) => (
      <XServerSettings settings={settings} onChange={handleSettingsChange} visibleFields={fields} />
    ),
    // Security is split by task (#6677): passwords, trust lists, local programs.
    security: (fields) => <SecuritySettings visibleFields={fields} />,
    "trusted-hosts": (fields) => (
      <TrustedHostsSettings visibleFields={fields} experimental={experimental} />
    ),
    "external-files": () => <ExternalFilesSettings />,
    monitoring: () => <MonitoringSettings />,
    editor: (fields) => (
      <>
        <EditorOpeningSettings
          settings={settings}
          onChange={handleSettingsChange}
          visibleFields={fields}
        />
        <Suspense fallback={<div className="settings-panel__lazy-fallback" />}>
          <EditorSettingsSection visibleFields={fields} />
        </Suspense>
      </>
    ),
    // What is installed and what can be installed first, then the gates (#5860).
    // A search shows only the blocks it matches (#8451): "update" is the update
    // check, not the whole page.
    plugins: (fields) => (
      <>
        {anyField(fields, ["pluginSettings"]) && (
          <PluginSettingsSection focusPluginId={focusPluginId} />
        )}
        {/* A search hit on a folded control opens it (#6678). */}
        {anyField(fields, PLUGIN_CATALOG_FIELDS) && (
          <PluginCatalogSettings
            revealIndexUrl={fields?.has("pluginIndexUrl") ?? false}
            revealUrlInstall={fields?.has("pluginInstallFromUrl") ?? false}
            autoBrowse={browsePluginsRequested}
            onAutoBrowseDone={handleAutoBrowseDone}
          />
        )}
        {/* A search shows a gate only when it matches, as the "changed" filter needs (#8402). */}
        {anyField(fields, ["frontendPluginsEnabled"]) && <FrontendPluginGateSettings />}
        {anyField(fields, ["nativePluginsEnabled"]) && <NativePluginGateSettings />}
        {anyField(fields, ["pluginUpdateCheckEnabled"]) && <PluginUpdateCheckSettings />}
        {anyField(fields, ["trustedPublishers"]) && <TrustedPublishersSettings />}
      </>
    ),
    // Stored data and the settings reset sit beside backup (#6814): a page of
    // their own would not fit the 1280x800 nav.
    backup: (fields) => (
      <>
        <BackupRestoreSettings visibleFields={fields} />
        <StoredDataSettings
          settings={settings}
          onChange={handleSettingsChange}
          visibleFields={fields}
        />
      </>
    ),
    import: () => <ImportMigrationSettings />,
    schedules: () => <SchedulesSettings />,
    "local-programs": (fields) => <LocalProgramsSettings visibleFields={fields} />,
    portable: () => <PortableModeSettings />,
    updates: (fields) => (
      <>
        <UpdateSettings visibleFields={fields} onScreen={isVisible} />
        <AboutSettingsLink visibleFields={fields} />
      </>
    ),
  };

  const renderContent = () => {
    if (!isSearchActive) {
      return (
        <>
          <SettingsPageReset
            label={CATEGORIES.find((c) => c.id === activeCategory)?.label ?? "Settings"}
            ids={changes.pageResetIds}
            shortcutActions={changes.pageShortcutActions}
            hint={activeCategory === "keyboard" ? KEYBOARD_PAGE_RESET_HINT : undefined}
            onChange={handleSettingsChange}
            onDone={focusActiveTab}
          />
          {sections[activeCategory]()}
        </>
      );
    }

    // Every category with a matching setting, best match first (#8404).
    const matched = (rankedCategories ?? []).flatMap(
      (id) => CATEGORIES.find((c) => c.id === id) ?? []
    );
    if (matched.length === 0 && shortcutResults.length === 0 && !keyQuery) {
      return (
        <SettingsNoResults
          query={searchQuery}
          changedOnly={changedOnly}
          onClear={clearSearch}
          onBrowseShortcuts={() => openShortcuts(searchQuery.trim())}
          onOpenPalette={openPalette}
          changedCount={changes.count}
          onShowChanged={showChanged}
        />
      );
    }
    return (
      <>
        {matched.map((c) => (
          <Fragment key={c.id}>
            {/* Where the result lives, and the way there (#5860). */}
            <div
              className="settings-panel__result-path"
              data-testid={`settings-result-path-${c.id}`}
            >
              <span>
                {CATEGORY_GROUPS.find((g) => g.categories.includes(c.id))?.label} ▸ {c.label}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => handleCategoryChange(c.id)}
                data-testid={`settings-result-show-${c.id}`}
              >
                Show in {c.label}
              </Button>
            </div>
            {sections[c.id](visibleFields)}
          </Fragment>
        ))}
        {(shortcutResults.length > 0 || keyQuery) && (
          <ShortcutSearchResults
            results={shortcutResults}
            query={searchQuery}
            keyQuery={keyQuery}
            onOpenShortcuts={openShortcuts}
          />
        )}
      </>
    );
  };

  return (
    <div
      ref={containerRef}
      className={`settings-panel ${isVisible ? "" : "settings-panel--hidden"}`}
      data-testid="settings-panel"
    >
      <SettingsSearch
        ref={searchInputRef}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        changedCount={changes.count}
        changedActive={changedOnly}
        onChangedToggle={toggleChanged}
      />
      <div
        className={`settings-panel__body ${isCompact ? "settings-panel__body--compact" : ""}`}
        data-testid="settings-panel-body"
      >
        <SettingsNav
          categories={CATEGORIES}
          iconMap={SETTINGS_ICONS}
          groups={CATEGORY_GROUPS}
          activeCategory={activeCategory}
          onCategoryChange={handleCategoryChange}
          highlightedCategories={highlightedCategories}
          isCompact={isCompact}
          panelId={panelId}
          attention={navAttention}
        />
        <div
          ref={contentRef}
          id={panelId}
          className="settings-panel__content"
          data-testid="settings-panel-content"
          // A search shows results from several categories, so it is no one
          // tab's panel then: a named region instead (#6598).
          {...(isSearchActive
            ? { role: "region", "aria-label": "Search results" }
            : { role: "tabpanel", "aria-labelledby": settingsTabId(panelId, activeCategory) })}
          onPointerDownCapture={rememberInteractedField}
          onKeyDownCapture={rememberInteractedField}
          onInputCapture={rememberInteractedField}
        >
          {/* The page title for heading navigation; the nav shows it visually (#6598). */}
          <h2 className="sr-only" data-testid="settings-page-heading">
            {isSearchActive
              ? "Search results"
              : (CATEGORIES.find((c) => c.id === activeCategory)?.label ?? "Settings")}
          </h2>
          <SettingsResetContext.Provider value={resetApi}>
            <SettingsSaveContext.Provider value={saveSettingsNow}>
              <SettingsSavedFieldContext.Provider value={saveAckValue}>
                {renderContent()}
              </SettingsSavedFieldContext.Provider>
            </SettingsSaveContext.Provider>
          </SettingsResetContext.Provider>
          {/* Persistent live region announcing each save. Visible only when no
              field shows the tick itself; otherwise it is read out but hidden. */}
          <span
            data-testid="settings-saved-ack"
            className={[
              "settings-panel__saved-ack",
              saveAck ? "settings-panel__saved-ack--visible" : "",
              saveAck === "failed" ? "settings-panel__saved-ack--failed" : "",
              savedFieldId !== null ? "sr-only" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            style={{ top: ackTop }}
            data-anchored={savedFieldId !== null ? "field" : "panel"}
            role="status"
            aria-live="polite"
          >
            {saveAck === "saved" && (
              <>
                <Check size={ICON_SIZE.xs} aria-hidden="true" />
                Saved
              </>
            )}
            {saveAck === "failed" && (
              <>
                <MEANING_ICONS.failure
                  className={MEANING_TONE_CLASS.failure}
                  size={ICON_SIZE.xs}
                  aria-hidden="true"
                />
                Not saved
                <span className="sr-only">: the change was undone</span>
              </>
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
