import React, { forwardRef, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "./Button";
import { Combobox, type ComboboxOption, type ComboboxProps } from "./Combobox";
import { Disclosure } from "./Disclosure";
import { ICON_SIZE } from "./iconSize";
import { t } from "@/i18n/catalog";
import { frontendLog } from "@/utils/frontendLog";
import { errorMessage } from "@/utils/errorMessage";
import "./ui.css";

/**
 * What the last detection found, shown as the picker's one status line
 * (#9505): still looking, how many were found, none (and what to do), or the
 * list cannot be read (and why, with the engine's own words behind Details).
 */
export type DetectedTargetStatus =
  | { state: "loading"; text: React.ReactNode }
  | { state: "found"; text: React.ReactNode }
  | { state: "empty"; text: React.ReactNode }
  | { state: "unavailable"; text: React.ReactNode; details?: string };

/** Props for {@link DetectedTargetPicker}. */
export interface DetectedTargetPickerProps extends ComboboxProps {
  /** The status line under the field. Omitted: no line. */
  status?: DetectedTargetStatus;
  /**
   * A short fact about the picked target, leading the status line (e.g. the
   * device behind a serial port).
   */
  note?: React.ReactNode;
  /** The option to mark "default" (e.g. WSL's default distribution). */
  defaultValue?: string;
  /**
   * Detect again. Shown as the one refresh button beside the field; while
   * its promise runs (or the status is `loading`) the button is disabled.
   */
  onRefresh?: () => void | Promise<unknown>;
  /** Accessible name of the refresh button, e.g. "Refresh container list". */
  refreshLabel?: string;
  /** Run {@link onRefresh} once when the field is first shown. */
  refreshOnShow?: boolean;
  /**
   * The line shown when the field holds a value the list does not contain
   * (e.g. "/dev/ttyUSB1 (not connected)"). Shown only once a non-empty list
   * is known and the field shows no error, which would say the same.
   */
  unlistedHint?: React.ReactNode;
  /** Whether `value` counts as listed; defaults to an exact option value. */
  isListed?: (value: string) => boolean;
  /** More lines under the status line (e.g. "Newly detected: …"). */
  children?: React.ReactNode;
}

/**
 * The one picker for a target termiHub detected (#9505): a serial port, a
 * container or Compose service, a WSL distribution. It is the shared
 * {@link Combobox} — pick from the list or type a value the list does not
 * have — with one refresh button, a "default" chip on the default option and
 * one status line under the field: "N found", "None found — what to do", or
 * "can't list — why" with Details.
 */
export const DetectedTargetPicker = forwardRef<HTMLInputElement, DetectedTargetPickerProps>(
  function DetectedTargetPicker(
    {
      status,
      note,
      defaultValue,
      onRefresh,
      refreshLabel,
      refreshOnShow = false,
      unlistedHint,
      isListed,
      children,
      options,
      ...combobox
    },
    ref
  ) {
    const testid = combobox["data-testid"];
    const [refreshing, setRefreshing] = useState(false);
    const mounted = useRef(true);
    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    }, []);

    const refresh = () => {
      if (!onRefresh) return;
      const pending = onRefresh();
      if (!(pending instanceof Promise)) return;
      setRefreshing(true);
      void (async () => {
        try {
          await pending;
        } catch (err: unknown) {
          // The field's own status line shows what the detection found.
          frontendLog("target_picker", `Refresh failed: ${errorMessage(err)}`);
        } finally {
          if (mounted.current) setRefreshing(false);
        }
      })();
    };

    // Rescan once when the field is shown, so a target added while the app
    // was open is listed without a click.
    const refreshRef = useRef(refresh);
    refreshRef.current = refresh;
    useEffect(() => {
      if (refreshOnShow) refreshRef.current();
    }, [refreshOnShow]);

    const marked: readonly ComboboxOption[] =
      defaultValue === undefined
        ? options
        : options.map((o) =>
            o.value === defaultValue && o.chip === undefined
              ? { ...o, chip: t("targetPicker.default") }
              : o
          );

    const value = combobox.value;
    // Only against a list that has entries: "none found" already says it all.
    const known = status?.state === "found";
    const listed = isListed ? isListed(value) : options.some((o) => o.value === value);
    const showUnlisted =
      unlistedHint !== undefined && known && value !== "" && !listed && !combobox.error;
    const busy = refreshing || status?.state === "loading";

    return (
      <>
        <div className="ui-target-picker__row">
          <Combobox ref={ref} options={marked} {...combobox} />
          {onRefresh && (
            <Button
              variant="secondary"
              size="sm"
              onClick={refresh}
              disabled={busy}
              title={refreshLabel}
              aria-label={refreshLabel}
              data-testid={testid ? `${testid}-refresh` : undefined}
            >
              <RefreshCw size={ICON_SIZE.sm} aria-hidden="true" />
            </Button>
          )}
        </div>
        {status && (
          <p
            className={
              "settings-form__hint" +
              (status.state === "unavailable" ? " settings-form__hint--warning" : "")
            }
            data-testid={testid ? `${testid}-status-line` : undefined}
          >
            <span>
              {note && (
                <>
                  <span data-testid={testid ? `${testid}-note` : undefined}>{note}</span>
                  {" · "}
                </>
              )}
              <span
                role="status"
                data-state={status.state}
                data-testid={testid ? `${testid}-status` : undefined}
              >
                {status.text}
              </span>
            </span>
          </p>
        )}
        {status?.state === "unavailable" && status.details && (
          <Disclosure className="settings-form__hint" summary={t("targetPicker.details")}>
            <span data-testid={testid ? `${testid}-status-details` : undefined}>
              {status.details}
            </span>
          </Disclosure>
        )}
        {showUnlisted && (
          <p
            className="settings-form__hint"
            data-testid={testid ? `${testid}-unlisted` : undefined}
          >
            {unlistedHint}
          </p>
        )}
        {children}
      </>
    );
  }
);
