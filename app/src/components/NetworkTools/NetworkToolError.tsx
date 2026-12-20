import { useEffect, useId, useRef, type RefObject } from "react";
import { Button, Disclosure, PaneNotice } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { useAppStore } from "@/store/appStore";
import { useProjectedAgents } from "@/store/useProjectedAgents";
import { useRunLocationStore } from "@/store/runLocationStore";
import type { NetworkTool } from "@/types/terminal";
import { isFocusUnclaimed } from "@/utils/focusGuard";
import { MEANING_ICONS, MEANING_TONE_CLASS } from "@/utils/meaningIcons";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { useTabRunLocation } from "./networkToolTab";
import {
  classifyNetworkError,
  invalidInputField,
  networkErrorCopy,
  type NetworkErrorPlace,
  type NetworkErrorStep,
} from "./networkErrors";

/** Props for {@link NetworkToolError}. */
export interface NetworkToolErrorProps {
  /** The raw backend error text. */
  error: string;
  /** The failure's machine slug, when the backend sent one (#6846). */
  code?: string | null;
  /** The tool that failed, which picks the wording and the next step. */
  tool: NetworkTool;
  /** The host the tool ran against, handed to the next-step tool. */
  host?: string;
}

const STEP_LABEL: Record<NetworkErrorStep, string> = {
  "dns-lookup": "Look up the name",
  traceroute: "Run traceroute",
};

/** Where `tool`'s runs go: the tab's own place, else the tool's "Run on" (#6878). */
function useRunPlace(tool: NetworkTool): NetworkErrorPlace {
  const tabLocation = useTabRunLocation();
  const toolLocation = useRunLocationStore((s) => s.networkToolLocations[tool]);
  const { remoteAgents } = useProjectedAgents();
  const location = tabLocation ?? toolLocation;
  if (location?.kind !== "agent") return { kind: "thisComputer" };
  const agent = remoteAgents.find((a) => a.id === location.agentId);
  return { kind: "agent", name: agent?.name ?? "the agent" };
}

/**
 * Mark the form field a rejected value belongs to (#8338): `aria-invalid`, the
 * error border and a description pointing at the notice, undone when the
 * notice goes. The field is focused when nothing else holds focus (the run
 * button that started the run is gone while it ran).
 */
function useMarkInvalidField(
  anchor: RefObject<HTMLElement | null>,
  fieldId: string | undefined,
  noticeId: string
): void {
  useEffect(() => {
    if (!fieldId) return;
    const panel = anchor.current?.closest(".network-panel") ?? document;
    const field = panel.querySelector<HTMLElement>(`[id="${fieldId}"]`);
    if (!field) return;
    const hadInvalid = field.getAttribute("aria-invalid");
    const hadDescribedBy = field.getAttribute("aria-describedby");
    const hadErrorClass = field.classList.contains("ui-input--error");
    field.setAttribute("aria-invalid", "true");
    field.classList.add("ui-input--error");
    field.setAttribute("aria-describedby", [hadDescribedBy, noticeId].filter(Boolean).join(" "));
    if (isFocusUnclaimed(field)) field.focus();
    return () => {
      if (hadInvalid === null) field.removeAttribute("aria-invalid");
      else field.setAttribute("aria-invalid", hadInvalid);
      if (!hadErrorClass) field.classList.remove("ui-input--error");
      if (hadDescribedBy === null) field.removeAttribute("aria-describedby");
      else field.setAttribute("aria-describedby", hadDescribedBy);
    };
  }, [anchor, fieldId, noticeId]);
}

/**
 * A network tool's failure (#6836), on the shared notice (#8338): the failure
 * glyph in a failure-toned frame (a permission limit is a warning), a
 * heading, one sentence, at most one next step (a sibling tool opened on the
 * same host, or the field a rejected value belongs to) and the raw text
 * behind "Details". An invalid input's sentence is the backend's own reason,
 * which names the value; an unrecognised failure shows its raw text in place.
 */
export function NetworkToolError({ error, code, tool, host }: NetworkToolErrorProps) {
  const openTool = useAppStore((s) => s.openNetworkDiagnosticTab);
  const place = useRunPlace(tool);
  const kind = classifyNetworkError(error, code);
  const copy = networkErrorCopy(kind, tool, { message: error, place });
  const anchor = useRef<HTMLDivElement>(null);
  const textId = useId();
  // An unrecognised failure, and a rejected input, show the backend's own
  // words in place: there is nothing more behind Details.
  const other = kind === "other";
  const inPlace = other || kind === "invalid";
  const field = kind === "invalid" ? invalidInputField(tool, error) : null;
  const target = host?.trim();
  const step = copy.step && target ? copy.step : undefined;
  const StepIcon = step ? NETWORK_TOOL_ICON[step] : null;
  const warning = kind === "permission";
  useMarkInvalidField(anchor, field?.id, textId);

  const actions =
    step && StepIcon ? (
      <Button
        variant="secondary"
        size="sm"
        icon={<StepIcon size={ICON_SIZE.sm} aria-hidden="true" />}
        onClick={() => openTool(step, target)}
        data-testid={`${tool}-error-step`}
      >
        {STEP_LABEL[step]}
      </Button>
    ) : field ? (
      <Button
        variant="secondary"
        size="sm"
        onClick={() => document.getElementById(field.id)?.focus()}
        data-testid={`${tool}-error-field`}
      >
        {`Edit ${field.label}`}
      </Button>
    ) : undefined;

  return (
    <div
      ref={anchor}
      className="network-error"
      role="alert"
      data-testid={`${tool}-error`}
      data-kind={kind}
      data-field={field?.id}
    >
      <PaneNotice
        placement="inline"
        tone={warning ? "warning" : "error"}
        icon={
          warning ? (
            <MEANING_ICONS.warning className={MEANING_TONE_CLASS.warning} data-icon="warning" />
          ) : (
            <MEANING_ICONS.failure className={MEANING_TONE_CLASS.failure} data-icon="failure" />
          )
        }
        heading={<span className="network-error__heading">{copy.heading}</span>}
        actions={actions}
      >
        <p id={textId} className="network-error__text">
          {other ? error : copy.text}
        </p>
        {!inPlace && (
          <Disclosure
            className="network-error__details"
            data-testid={`${tool}-error-details`}
            summary="Details"
          >
            <code className="network-error__raw">{error}</code>
          </Disclosure>
        )}
      </PaneNotice>
    </div>
  );
}
