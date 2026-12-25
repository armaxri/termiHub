import { useCallback, useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import { Button, Input } from "@/components/ui";
import { isImeComposing } from "@/utils/imeComposition";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { SettingsField } from "./SettingsField";
import { urlFieldError } from "./PluginUrlInstall";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";

/** Shown when the index URL setting is unset — mirrors the backend default. */
export const DEFAULT_PLUGIN_INDEX_URL =
  "https://raw.githubusercontent.com/armaxri/termiHub/main/docs/plugin-index/index.json";

/** Props for {@link PluginIndexUrlOverride}. */
export interface PluginIndexUrlOverrideProps {
  /** Open the disclosure, e.g. because Settings search matched the index URL. */
  reveal?: boolean;
  /** Reports whether the draft URL is invalid, so Browse can be disabled meanwhile. */
  onInvalidChange: (invalid: boolean) => void;
  /** Called after a new index URL is saved, so a loaded list is dropped. */
  onSaved: () => void;
}

/**
 * "Use a different plugin index" (#6678): the advanced override of the plugin
 * index URL, folded under Browse so the main action comes first. It starts open
 * when a custom index is in use, so a non-default source is never hidden.
 */
export function PluginIndexUrlOverride({
  reveal = false,
  onInvalidChange,
  onSaved,
}: PluginIndexUrlOverrideProps) {
  const settings = useProjectedSettings();
  const updateSettingsWith = useAppStore((s) => s.updateSettingsWith);
  const savedUrl = settings.pluginIndexUrl ?? "";
  const [urlDraft, setUrlDraft] = useState(savedUrl);
  const [open, setOpen] = useState(savedUrl !== "");
  const bodyId = useId();

  useEffect(() => setUrlDraft(savedUrl), [savedUrl]);
  useEffect(() => {
    if (reveal) setOpen(true);
  }, [reveal]);

  const urlError = urlFieldError(urlDraft);
  // An invalid draft keeps Browse disabled, so its error is never folded away.
  const expanded = open || urlError !== null;
  useEffect(() => onInvalidChange(urlError !== null), [urlError, onInvalidChange]);

  const saveUrl = useCallback(
    (next: string) => {
      const trimmed = next.trim();
      if (urlFieldError(trimmed) || trimmed === savedUrl) return;
      void updateSettingsWith((s) => ({
        ...s,
        pluginIndexUrl: trimmed === "" ? undefined : trimmed,
      }));
      onSaved();
    },
    [savedUrl, updateSettingsWith, onSaved]
  );

  return (
    <div
      {...settingAnchorProps(settingAnchor("pluginIndexUrl"))}
      className="plugin-catalog__index-override"
    >
      <Button
        variant="ghost"
        size="sm"
        icon={expanded ? <ChevronDown size={ICON_SIZE.sm} /> : <ChevronRight size={ICON_SIZE.sm} />}
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        data-testid="plugin-catalog-url-disclosure"
      >
        Use a different plugin index
      </Button>
      {expanded && (
        <div id={bodyId} className="plugin-catalog__index-override-body">
          <SettingsField
            label="Plugin index URL"
            hint={
              savedUrl
                ? "A custom index. Only use indexes you trust."
                : "The termiHub-maintained index (default)."
            }
            error={urlError ?? undefined}
          >
            <Input
              value={urlDraft}
              placeholder={DEFAULT_PLUGIN_INDEX_URL}
              onChange={(e) => setUrlDraft(e.target.value)}
              onBlur={() => saveUrl(urlDraft)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") saveUrl(urlDraft);
              }}
              spellCheck={false}
              data-testid="plugin-catalog-url"
            />
          </SettingsField>
          {savedUrl && (
            <Button
              variant="ghost"
              size="sm"
              icon={<RotateCcw size={ICON_SIZE.sm} />}
              onClick={() => saveUrl("")}
              data-testid="plugin-catalog-url-reset"
            >
              Use default index
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
