import { Monitor } from "lucide-react";
import { Tooltip } from "@/components/ui";
import type { PluginPlatformEntry } from "./pluginPlatforms";
import "./Plugins.css";

/** Props for {@link PluginPlatformList}. */
export interface PluginPlatformListProps {
  /** The package's platforms (from `pluginPlatformSupport`). */
  entries: PluginPlatformEntry[];
  /** Prefix for the list's test ids (e.g. `plugin-install`). */
  testIdBase: string;
}

/**
 * The "Supported Platforms" list of a native plugin package (#3507): every
 * platform the package ships a library for, by friendly name, with this
 * computer's entry marked. The target triple (`x86_64-unknown-linux-gnu`) is
 * build jargon most users never need, so it sits in the name's tooltip
 * (#9948); a triple with no friendly name is shown as the name itself.
 */
export function PluginPlatformList({ entries, testIdBase }: PluginPlatformListProps) {
  return (
    <ul className="plugin-platforms" data-testid={`${testIdBase}-platforms`}>
      {entries.map((entry) => {
        const labelTestId = `${testIdBase}-platform-label-${entry.triple}`;
        return (
          <li
            key={entry.triple}
            className={`plugin-platforms__item${entry.isCurrent ? " plugin-platforms__item--current" : ""}`}
            data-testid={`${testIdBase}-platform-${entry.triple}`}
          >
            <Monitor className="plugin-platforms__icon" aria-hidden="true" />
            {entry.label !== entry.triple ? (
              <Tooltip content={entry.triple} side="top">
                <span
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable so a keyboard user can open its tooltip (WCAG 1.4.13); the tooltip becomes its description
                  tabIndex={0}
                  className="plugin-platforms__label"
                  data-testid={labelTestId}
                >
                  {entry.label}
                </span>
              </Tooltip>
            ) : (
              <span className="plugin-platforms__label" data-testid={labelTestId}>
                {entry.label}
              </span>
            )}
            {entry.isCurrent && (
              <span
                className="plugin-platforms__current"
                data-testid={`${testIdBase}-platform-current`}
              >
                This computer
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
