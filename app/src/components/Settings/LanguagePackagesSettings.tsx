import { useState, useMemo, useCallback } from "react";
import { PackagePlus, PackageMinus } from "lucide-react";
import { useProjectedSettings } from "@/store/useProjectedSettings";
import {
  ALL_LANGUAGE_PACKAGES,
  BUILTIN_PACKAGE_IDS,
  type LanguagePackageInfo,
} from "@/utils/monacoLanguagePackages";
import { registerAdditionalLanguagePackages } from "@/utils/monacoCustomLanguages";
import {
  Badge,
  Button,
  Chip,
  Tooltip,
  EmptyState,
  ListEmptyState,
  SearchInput,
  ListRow,
} from "@/components/ui";
import { useListFilter, type ListFilterFields } from "@/hooks/useListFilter";
import { SettingsSectionHeading } from "./SettingsSectionHeading";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { noResultsLabel, searchPlaceholder } from "@/utils/searchHighlight";
import { settingAnchor, settingAnchorProps } from "./settingsAnchors";
import { useSettingsSave } from "./settingsSave";
import { useSettingsSaveScope } from "./settingsSavedAck";

/** The setting this page saves, named in a failed save's toast (#9431). */
const PACKAGES_SETTING = "Language packages";
interface LanguagePackagesSettingsProps {
  visibleFields?: Set<string>;
}

/**
 * Searchable text of a language package: its id and display name. Module-level
 * so the {@link useListFilter} memo stays stable across renders.
 */
const languagePackageFields: ListFilterFields<LanguagePackageInfo> = (pkg) => [pkg.id, pkg.name];

/**
 * Ids uninstalled during this app session. Their grammars stay loaded in Monaco
 * until restart, so the Installed list keeps showing them with a "restart required"
 * badge. Module-level (not component state) so the hint survives the settings
 * panel being closed and reopened; it resets naturally on app restart.
 */
const pendingUninstallIds = new Set<string>();

/**
 * Test hook: forget every pending uninstall.
 *
 * @internal Test-only hook; no production code calls it.
 */
export function resetPendingLanguagePackageUninstalls(): void {
  pendingUninstallIds.clear();
}

/**
 * Settings panel for installing additional Shiki language packages.
 *
 * Users can browse ~235 TextMate grammars bundled with Shiki (the same set
 * VS Code uses) and install them for syntax highlighting in the file editor.
 * Built-in packages (cmake, toml, nginx, nix) are always active and cannot
 * be removed.
 */
export function LanguagePackagesSettings({ visibleFields }: LanguagePackagesSettingsProps) {
  const settings = useProjectedSettings();
  const saveSettings = useSettingsSave();
  const saveScope = useSettingsSaveScope();

  const [pendingUninstall, setPendingUninstall] = useState<ReadonlySet<string>>(
    () => new Set(pendingUninstallIds)
  );
  const {
    query: searchQuery,
    setQuery: setSearchQuery,
    filtered: filteredPackages,
  } = useListFilter(ALL_LANGUAGE_PACKAGES, languagePackageFields);

  const show = (field: string) => !visibleFields || visibleFields.has(field);

  const installed: ReadonlySet<string> = useMemo(
    () => new Set(settings.installedLanguagePackages ?? []),
    [settings.installedLanguagePackages]
  );

  const handleInstall = useCallback(
    (id: string) => {
      saveSettings(
        (s) => ({
          ...s,
          installedLanguagePackages: [...(s.installedLanguagePackages ?? []), id],
        }),
        { setting: PACKAGES_SETTING }
      );
      void registerAdditionalLanguagePackages([id]);
      // Reinstalling cancels a pending uninstall: the grammar never left.
      if (pendingUninstallIds.delete(id)) setPendingUninstall(new Set(pendingUninstallIds));
    },
    [saveSettings]
  );

  const handleUninstall = useCallback(
    (id: string) => {
      saveSettings(
        (s) => {
          const updated = (s.installedLanguagePackages ?? []).filter((p) => p !== id);
          return { ...s, installedLanguagePackages: updated.length > 0 ? updated : undefined };
        },
        { setting: PACKAGES_SETTING }
      );
      pendingUninstallIds.add(id);
      setPendingUninstall(new Set(pendingUninstallIds));
    },
    [saveSettings]
  );

  // Installed packages plus uninstalled-but-still-loaded ones (pending restart).
  const installedPackages = useMemo(
    () => ALL_LANGUAGE_PACKAGES.filter((p) => installed.has(p.id) || pendingUninstall.has(p.id)),
    [installed, pendingUninstall]
  );

  return (
    <div
      {...saveScope.scopeProps}
      className="settings-panel__category"
      data-testid="language-packages-settings"
    >
      {show("installedLanguagePackages") && (
        <>
          <SettingsSectionHeading>
            Language packages
            {saveScope.mark}
          </SettingsSectionHeading>

          {/* Installed packages */}
          <div
            {...settingAnchorProps(settingAnchor("installedLanguagePackages"))}
            className="settings-panel__section"
          >
            <div className="settings-panel__section-header">
              <SettingsSectionHeading>Installed</SettingsSectionHeading>
            </div>
            <p className="settings-panel__description">
              Built-in packages are always active. User-installed packages are loaded on startup.
              Uninstalling takes effect after a restart.
            </p>

            <ul className="settings-panel__file-list">
              {/* Built-in (always on) */}
              {ALL_LANGUAGE_PACKAGES.filter((p) => BUILTIN_PACKAGE_IDS.has(p.id)).map((pkg) => (
                <ListRow key={pkg.id}>
                  <span className="settings-panel__file-path" style={{ fontFamily: "monospace" }}>
                    {pkg.id}
                  </span>
                  <span
                    className="settings-panel__file-path settings-panel__file-path--secondary"
                    style={{ fontFamily: "monospace" }}
                  >
                    {pkg.name}
                  </span>
                  <Chip label="built-in" data-testid={`lang-pkg-builtin-${pkg.id}`} />
                </ListRow>
              ))}

              {/* User-installed */}
              {installedPackages.map((pkg) => {
                const awaitingRestart = !installed.has(pkg.id);
                return (
                  <ListRow key={pkg.id} data-testid={`lang-pkg-installed-${pkg.id}`}>
                    <span className="settings-panel__file-path" style={{ fontFamily: "monospace" }}>
                      {pkg.id}
                    </span>
                    <span
                      className="settings-panel__file-path settings-panel__file-path--secondary"
                      style={{ fontFamily: "monospace" }}
                    >
                      {pkg.name}
                    </span>
                    {awaitingRestart ? (
                      <Tooltip content={`${pkg.name} is uninstalled and unloads after a restart`}>
                        {/* Focusable so a keyboard user can open its tooltip (WCAG 1.4.13). */}
                        <Badge tone="warning" tabIndex={0}>
                          restart required
                        </Badge>
                      </Tooltip>
                    ) : (
                      <Tooltip content={`Uninstall ${pkg.name}`}>
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          icon={<PackageMinus size={ICON_SIZE.sm} />}
                          onClick={() => handleUninstall(pkg.id)}
                          aria-label={`Uninstall ${pkg.name}`}
                          data-testid={`lang-pkg-uninstall-${pkg.id}`}
                        />
                      </Tooltip>
                    )}
                  </ListRow>
                );
              })}
            </ul>
            {/* After the list, not in it: a ul holds only li (#10292). */}
            {installedPackages.length === 0 && (
              <ListEmptyState
                title="No additional packages yet"
                hint="Install one from Available packages below to highlight more languages."
                data-testid="lang-pkg-installed-empty"
              />
            )}
          </div>

          {/* Package browser */}
          <div className="settings-panel__section">
            <div className="settings-panel__section-header">
              <SettingsSectionHeading>Available packages</SettingsSectionHeading>
            </div>
            <p className="settings-panel__description">
              {ALL_LANGUAGE_PACKAGES.length} language packages from Shiki's TextMate grammar library
              (the same grammars used by VS Code). Installed packages are active immediately; the
              language ID can be used in File type mappings.
            </p>

            <div className="settings-panel__create-prompt">
              <SearchInput
                value={searchQuery}
                onValueChange={setSearchQuery}
                placeholder={searchPlaceholder("language packages")}
                aria-label={searchPlaceholder("language packages")}
                clearLabel="Clear language search"
                data-testid="lang-pkg-search"
              />
            </div>

            {filteredPackages.length === 0 ? (
              <EmptyState
                variant="panel"
                announce
                title={noResultsLabel("language packages", searchQuery)}
              />
            ) : (
              <ul
                className="settings-panel__file-list"
                style={{ maxHeight: "320px", overflowY: "auto" }}
              >
                {filteredPackages.map((pkg) => {
                  const isBuiltin = BUILTIN_PACKAGE_IDS.has(pkg.id);
                  const isInstalled = installed.has(pkg.id);
                  return (
                    <ListRow key={pkg.id}>
                      <span
                        className="settings-panel__file-path"
                        style={{ fontFamily: "monospace" }}
                      >
                        {pkg.id}
                      </span>
                      <span
                        className="settings-panel__file-path settings-panel__file-path--secondary"
                        style={{ fontFamily: "monospace" }}
                      >
                        {pkg.name}
                      </span>
                      {isBuiltin ? (
                        <Chip
                          label="built-in"
                          data-testid={`lang-pkg-available-builtin-${pkg.id}`}
                        />
                      ) : isInstalled ? (
                        <Chip
                          label="installed"
                          data-testid={`lang-pkg-available-installed-${pkg.id}`}
                        />
                      ) : (
                        <Tooltip content={`Install ${pkg.name}`}>
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            icon={<PackagePlus size={ICON_SIZE.sm} />}
                            onClick={() => handleInstall(pkg.id)}
                            aria-label={`Install ${pkg.name}`}
                            data-testid={`lang-pkg-install-${pkg.id}`}
                          />
                        </Tooltip>
                      )}
                    </ListRow>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
