import { useRef } from "react";
import { Modal, Button, Checkbox, RadioGroup, RadioGroupItem } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import {
  LayoutConfig,
  ActivityBarPosition,
  SidebarPosition,
  LAYOUT_PRESETS,
} from "@/types/connection";
import { HIDDEN_STATUS_BAR_HINT } from "@/components/StatusBar/HiddenStatusBarPill";
import { LayoutPreview } from "./LayoutPreview";
import "./CustomizeLayoutDialog.css";

/** Preset metadata for rendering cards. */
const PRESET_LIST: { key: string; label: string }[] = [
  { key: "default", label: "Default" },
  { key: "focus", label: "Focus" },
  { key: "zen", label: "Zen" },
];

/**
 * Returns the preset key that exactly matches the given config,
 * or `null` if the config doesn't match any preset.
 */
export function getActivePreset(config: LayoutConfig): string | null {
  for (const [key, preset] of Object.entries(LAYOUT_PRESETS)) {
    if (
      config.activityBarPosition === preset.activityBarPosition &&
      config.sidebarPosition === preset.sidebarPosition &&
      config.sidebarVisible === preset.sidebarVisible &&
      config.statusBarVisible === preset.statusBarVisible
    ) {
      return key;
    }
  }
  return null;
}

interface PresetSchematicProps {
  config: LayoutConfig;
}

/** Tiny CSS schematic showing the layout arrangement. */
function PresetSchematic({ config }: PresetSchematicProps) {
  const abPos = config.activityBarPosition;
  const sbPos = config.sidebarPosition;
  const sbVisible = config.sidebarVisible;
  const statusVisible = config.statusBarVisible;

  const abIsTop = abPos === "top";
  const abIsHidden = abPos === "hidden";

  return (
    <div className="customize-layout-dialog__schematic">
      {abIsTop && <div className="customize-layout-dialog__schematic-ab--top" />}
      <div className="customize-layout-dialog__schematic-main">
        {!abIsTop && !abIsHidden && abPos === "left" && (
          <div className="customize-layout-dialog__schematic-ab" />
        )}
        {sbVisible && sbPos === "left" && (
          <div className="customize-layout-dialog__schematic-sidebar" />
        )}
        <div className="customize-layout-dialog__schematic-terminal" />
        {sbVisible && sbPos === "right" && (
          <div className="customize-layout-dialog__schematic-sidebar" />
        )}
        {!abIsTop && !abIsHidden && abPos === "right" && (
          <div className="customize-layout-dialog__schematic-ab" />
        )}
      </div>
      {statusVisible && <div className="customize-layout-dialog__schematic-statusbar" />}
    </div>
  );
}

/**
 * Global dialog for customizing the application layout.
 * Reads open state from the Zustand store — no props needed.
 */
export function CustomizeLayoutDialog() {
  const open = useAppStore((s) => s.layoutDialogOpen);
  const layoutConfig = useAppStore((s) => s.layoutConfig);
  const setOpen = useAppStore((s) => s.setLayoutDialogOpen);
  const updateLayout = useAppStore((s) => s.updateLayoutConfig);
  const applyPreset = useAppStore((s) => s.applyLayoutPreset);

  // Track the last non-hidden Activity bar position so unchecking/rechecking
  // visibility restores it rather than defaulting to "left".
  const lastNonHiddenPos = useRef<"left" | "right" | "top">(
    layoutConfig.activityBarPosition !== "hidden" ? layoutConfig.activityBarPosition : "left"
  );

  // Keep the ref in sync when the user picks a visible position
  if (layoutConfig.activityBarPosition !== "hidden") {
    lastNonHiddenPos.current = layoutConfig.activityBarPosition;
  }

  const activePreset = getActivePreset(layoutConfig);
  const abHidden = layoutConfig.activityBarPosition === "hidden";

  const handlePreset = (key: string) => {
    applyPreset(key as "default" | "focus" | "zen");
  };

  const handleActivityBarVisibilityChange = (visible: boolean) => {
    if (visible) {
      updateLayout({ activityBarPosition: lastNonHiddenPos.current });
    } else {
      updateLayout({ activityBarPosition: "hidden" });
    }
  };

  const handleActivityBarPosition = (pos: ActivityBarPosition) => {
    if (pos !== "hidden") {
      lastNonHiddenPos.current = pos;
    }
    updateLayout({ activityBarPosition: pos });
  };

  const handleSidebarVisible = (visible: boolean) => {
    updateLayout({ sidebarVisible: visible });
  };

  const handleSidebarPosition = (pos: SidebarPosition) => {
    updateLayout({ sidebarPosition: pos });
  };

  const handleStatusBarVisible = (visible: boolean) => {
    updateLayout({ statusBarVisible: visible });
  };

  return (
    <Modal
      open={open}
      onOpenChange={setOpen}
      title="Customize layout"
      hideClose
      footer={
        <>
          <Button
            variant="secondary"
            onClick={() => applyPreset("default")}
            data-testid="layout-reset-default"
          >
            Reset to default
          </Button>
          <Button variant="primary" onClick={() => setOpen(false)} data-testid="layout-close">
            Close
          </Button>
        </>
      }
    >
      <div className="customize-layout-dialog__body">
        {/* Presets */}
        <div className="customize-layout-dialog__presets">
          {PRESET_LIST.map(({ key, label }) => (
            <button
              key={key}
              className={`customize-layout-dialog__preset${activePreset === key ? " customize-layout-dialog__preset--active" : ""}`}
              onClick={() => handlePreset(key)}
              data-testid={`layout-preset-${key}`}
            >
              <PresetSchematic config={LAYOUT_PRESETS[key]} />
              <span className="customize-layout-dialog__preset-label">{label}</span>
            </button>
          ))}
        </div>

        {/* Activity bar */}
        <div className="customize-layout-dialog__section">
          <span className="customize-layout-dialog__section-title">Activity bar</span>
          <div className="customize-layout-dialog__control-row">
            <label className="customize-layout-dialog__label">
              <Checkbox
                checked={!abHidden}
                onCheckedChange={handleActivityBarVisibilityChange}
                aria-label="Activity bar visible"
                data-testid="layout-ab-visible"
              />
              <span>Visible</span>
            </label>
            <RadioGroup
              className="customize-layout-dialog__radio-group"
              orientation="horizontal"
              value={abHidden ? lastNonHiddenPos.current : layoutConfig.activityBarPosition}
              onValueChange={(v) => handleActivityBarPosition(v as ActivityBarPosition)}
              disabled={abHidden}
              aria-label="Activity bar position"
            >
              {(["left", "right", "top"] as ActivityBarPosition[]).map((pos) => (
                <label
                  key={pos}
                  className={`customize-layout-dialog__radio-label${abHidden ? " customize-layout-dialog__radio-label--disabled" : ""}`}
                >
                  <RadioGroupItem
                    value={pos}
                    aria-label={pos.charAt(0).toUpperCase() + pos.slice(1)}
                    data-testid={`layout-ab-${pos}`}
                  />
                  <span>{pos.charAt(0).toUpperCase() + pos.slice(1)}</span>
                </label>
              ))}
            </RadioGroup>
          </div>
        </div>

        {/* Sidebar */}
        <div className="customize-layout-dialog__section">
          <span className="customize-layout-dialog__section-title">Sidebar</span>
          <div className="customize-layout-dialog__control-row">
            <label className="customize-layout-dialog__label">
              <Checkbox
                checked={layoutConfig.sidebarVisible}
                onCheckedChange={handleSidebarVisible}
                aria-label="Sidebar visible"
                data-testid="layout-sidebar-visible"
              />
              <span>Visible</span>
            </label>
            <RadioGroup
              className="customize-layout-dialog__radio-group"
              orientation="horizontal"
              value={layoutConfig.sidebarPosition}
              onValueChange={(v) => handleSidebarPosition(v as SidebarPosition)}
              disabled={!layoutConfig.sidebarVisible}
              aria-label="Sidebar position"
            >
              {(["left", "right"] as SidebarPosition[]).map((pos) => (
                <label
                  key={pos}
                  className={`customize-layout-dialog__radio-label${!layoutConfig.sidebarVisible ? " customize-layout-dialog__radio-label--disabled" : ""}`}
                >
                  <RadioGroupItem
                    value={pos}
                    aria-label={pos.charAt(0).toUpperCase() + pos.slice(1)}
                    data-testid={`layout-sidebar-${pos}`}
                  />
                  <span>{pos.charAt(0).toUpperCase() + pos.slice(1)}</span>
                </label>
              ))}
            </RadioGroup>
          </div>
        </div>

        {/* Status bar */}
        <div className="customize-layout-dialog__section">
          <span className="customize-layout-dialog__section-title">Status bar</span>
          <div className="customize-layout-dialog__control-row">
            <label className="customize-layout-dialog__label">
              <Checkbox
                checked={layoutConfig.statusBarVisible}
                onCheckedChange={handleStatusBarVisible}
                aria-label="Status bar visible"
                aria-describedby="layout-statusbar-hint"
                data-testid="layout-statusbar-visible"
              />
              <span>Visible</span>
            </label>
          </div>
          {/* What stays shown when it is off (#9500): the fallback pill at the top right. */}
          <p
            id="layout-statusbar-hint"
            className="customize-layout-dialog__hint"
            data-testid="layout-statusbar-hint"
          >
            {HIDDEN_STATUS_BAR_HINT}
          </p>
        </div>

        {/* Layout preview */}
        <div className="customize-layout-dialog__section">
          <span className="customize-layout-dialog__section-title">Layout preview</span>
          <LayoutPreview layout={layoutConfig} />
        </div>
      </div>
    </Modal>
  );
}
