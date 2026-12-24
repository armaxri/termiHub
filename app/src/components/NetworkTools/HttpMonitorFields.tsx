import type { Ref } from "react";
import { Checkbox, Field, Input, NumberInput, Select } from "@/components/ui";
import { RunLocationSelect } from "@/components/RunLocationSelect";
import type { RemoteAgentDefinition } from "@/types/connection";
import { t } from "@/i18n/catalog";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { ITEM_DESCRIPTION_MAX_LENGTH } from "@/utils/itemDescription";
import {
  MIN_INTERVAL_MS,
  MIN_TIMEOUT_MS,
  MONITOR_DESCRIPTION_HINT,
  msInWords,
  type DraftErrors,
  type HttpMonitorDraft,
} from "./httpMonitorDraft";

/** HTTP methods offered by the monitor's Method dropdown. */
const HTTP_METHOD_OPTIONS = [
  { value: "GET", label: "GET" },
  { value: "HEAD", label: "HEAD" },
  { value: "POST", label: "POST" },
];

interface HttpMonitorFieldsProps {
  draft: HttpMonitorDraft;
  onChange: (patch: Partial<HttpMonitorDraft>) => void;
  errors: DraftErrors;
  agents: RemoteAgentDefinition[];
  urlRef?: Ref<HTMLInputElement>;
  /** The URL field was left: it may now say it is wrong. */
  onUrlLeft: () => void;
}

/** The HTTP monitor form's fields, for a new monitor or a saved one (#6343). */
export function HttpMonitorFields({
  draft,
  onChange,
  errors,
  agents,
  urlRef,
  onUrlLeft,
}: HttpMonitorFieldsProps) {
  const chooseWhere = draft.runLocation === null;
  return (
    <>
      {/* Run on first, under the heading, as every network tool shows it (#7089, #8434). */}
      <div className="network-panel__runon" data-testid="http-monitor-runon">
        <div className="network-panel__runon-row">
          <span className="network-panel__runon-label">{t("networkTool.runOn.label")}</span>
          <RunLocationSelect
            value={draft.runLocation}
            agents={agents}
            onChange={(runLocation) => onChange({ runLocation })}
            placeholder={t("monitor.repair.choose")}
            aria-label="Run HTTP monitor on"
            data-testid="http-monitor-run-location"
          />
        </div>
        {chooseWhere && (
          <span className="ui-field__msg" role="alert" data-testid="field-error">
            <MEANING_ICONS.failure
              className={`ui-field__msg-icon ${MEANING_TONE_CLASS.failure}`}
              aria-hidden="true"
            />
            {t("monitor.repair.chooseWhere")}
          </span>
        )}
      </div>
      <div className="network-panel__form">
        <Field
          className="network-panel__field network-panel__field--wide"
          label="URL"
          htmlFor="http-monitor-url"
          error={errors.url ?? undefined}
        >
          <Input
            ref={urlRef}
            id="http-monitor-url"
            value={draft.url}
            onChange={(e) => onChange({ url: e.target.value })}
            onBlur={onUrlLeft}
            error={!!errors.url}
            placeholder="https://example.com"
            data-testid="http-monitor-url"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Method"
          htmlFor="http-monitor-method"
        >
          <Select
            value={draft.method}
            onChange={(method) => onChange({ method })}
            options={HTTP_METHOD_OPTIONS}
            aria-label="HTTP method"
            data-testid="http-monitor-method"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Interval (ms)"
          htmlFor="http-monitor-interval"
          error={errors.interval ?? undefined}
          hint={msInWords(draft.intervalMs)}
        >
          <NumberInput
            id="http-monitor-interval"
            min={MIN_INTERVAL_MS}
            value={draft.intervalMs}
            onValueChange={(intervalMs) => onChange({ intervalMs })}
            error={!!errors.interval}
            data-testid="http-monitor-interval"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Expected status"
          htmlFor="http-monitor-expected-status"
          error={errors.status ?? undefined}
        >
          <NumberInput
            id="http-monitor-expected-status"
            value={draft.expectedStatus}
            onValueChange={(expectedStatus) => onChange({ expectedStatus })}
            error={!!errors.status}
            placeholder="200"
            data-testid="http-monitor-expected-status"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Timeout (ms)"
          htmlFor="http-monitor-timeout"
          error={errors.timeout ?? undefined}
          hint={msInWords(draft.timeoutMs)}
        >
          <NumberInput
            id="http-monitor-timeout"
            min={MIN_TIMEOUT_MS}
            value={draft.timeoutMs}
            onValueChange={(timeoutMs) => onChange({ timeoutMs })}
            error={!!errors.timeout}
            data-testid="http-monitor-timeout"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Private network"
          htmlFor="http-monitor-allow-private"
          hint="Allow localhost / LAN"
        >
          <Checkbox
            id="http-monitor-allow-private"
            checked={draft.allowPrivateNetwork}
            onCheckedChange={(allowPrivateNetwork) => onChange({ allowPrivateNetwork })}
            data-testid="http-monitor-allow-private"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--text"
          label="Name (optional)"
          htmlFor="http-monitor-name"
          hint="Shown in the sidebar instead of the URL."
        >
          <Input
            id="http-monitor-name"
            value={draft.name}
            onChange={(e) => onChange({ name: e.target.value })}
            placeholder="e.g. Shop front page"
            data-testid="http-monitor-name"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--text"
          label="Description (optional)"
          htmlFor="http-monitor-description"
          hint={MONITOR_DESCRIPTION_HINT}
        >
          <Input
            id="http-monitor-description"
            value={draft.description}
            onChange={(e) => onChange({ description: e.target.value })}
            maxLength={ITEM_DESCRIPTION_MAX_LENGTH}
            placeholder="What this monitor watches"
            data-testid="http-monitor-description"
          />
        </Field>
      </div>
    </>
  );
}
