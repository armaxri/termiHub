import { useCallback, useEffect, useMemo, useState } from "react";
import type { SettingsField } from "@/types/schema";
import { listAgentDockerContainers, listDockerContainers } from "@/services/api";
import type { DockerContainerInfo } from "@/services/api";
import {
  DetectedTargetPicker,
  type ComboboxOption,
  type DetectedTargetStatus,
} from "@/components/ui";
import { backendErrorMessage } from "@/utils/backendErrorCode";
import { runtimeUnavailableHeading } from "@/utils/connectionErrorHints";
import { t, tf } from "@/i18n/catalog";
import { itemMatchesQuery } from "@/hooks/useListFilter";
import {
  composeServicesFromContainers,
  groupContainersByComposeProject,
  runningFirst,
} from "./dockerContainerGroups";

/** See `DynamicFieldProps.containerContext`. */
export interface ContainerContext {
  /** Selected container runtime setting (`auto` / `docker` / `podman`). */
  runtime?: string;
  /** False when the containers cannot be listed at all (agent-hosted, no agent id). */
  listingEnabled: boolean;
  /**
   * List the containers of this connected agent's host instead of the local
   * runtime (#3424). An agent too old to list containers degrades to the
   * typed name/ID field.
   */
  agentId?: string;
}

type ContainerListState =
  | { status: "loading" }
  | { status: "loaded"; containers: DockerContainerInfo[] }
  | { status: "error"; message: string }
  /** The agent predates `docker.list_containers` (#3424). */
  | { status: "unsupported" };

/** Fetch the picker's containers from the agent (when given) or the local runtime. */
async function fetchContainers(
  runtime: string | undefined,
  agentId: string | undefined
): Promise<ContainerListState> {
  if (agentId === undefined) {
    return { status: "loaded", containers: await listDockerContainers(runtime) };
  }
  const result = await listAgentDockerContainers(agentId, runtime);
  return result.supported
    ? { status: "loaded", containers: result.containers }
    : { status: "unsupported" };
}

/** The substring-searchable fields of a container (its ID is prefix-matched separately). */
function containerTextFields(c: DockerContainerInfo): ReadonlyArray<string | undefined> {
  return [c.name, c.image, c.composeProject, c.composeService];
}

/**
 * Match of the typed text against a container's name, image, compose project or
 * compose service (case- and diacritic-insensitive substring, through the shared
 * {@link itemMatchesQuery}, #4582) or its ID. The ID stays a case-insensitive
 * **prefix** match, as `docker` accepts an ID prefix: a substring hit in the
 * middle of a hex ID would only add noise.
 */
export function containerMatches(c: DockerContainerInfo, query: string): boolean {
  const q = query.trim();
  if (q === "") return true;
  return (
    itemMatchesQuery(c, containerTextFields, q) || c.id.toLowerCase().startsWith(q.toLowerCase())
  );
}

/** The list a picker offers, with what each option is matched by. */
interface ContainerOptions {
  options: ComboboxOption[];
  /** Whether a typed query matches the option with this value. */
  matches: (option: ComboboxOption, query: string) => boolean;
  /** Whether the typed value names a listed entry. */
  isListed: (value: string) => boolean;
  /** Whether the entry the value names is stopped. */
  isStopped: (value: string) => boolean;
}

/**
 * The containers as picker options: running first, grouped under their Compose
 * project (#3425), stopped ones chipped (#8757). A container's description is
 * its Compose service, image and status.
 */
function containerOptions(containers: DockerContainerInfo[]): ContainerOptions {
  const groups = runningFirst(groupContainersByComposeProject(containers));
  const flat = groups.length === 1 && groups[0].project === null;
  const byName = new Map(containers.map((c) => [c.name, c]));
  const options = groups.flatMap((g) =>
    g.containers.map(
      (c): ComboboxOption => ({
        value: c.name,
        label: c.name,
        chip: c.running ? undefined : t("connection.containerList.stopped"),
        group: flat
          ? undefined
          : g.project === null
            ? "Other containers"
            : `Compose project: ${g.project}`,
        description: [
          c.composeService && `service: ${c.composeService}`,
          c.image,
          c.running ? c.status || "running" : c.status || c.state,
        ]
          .filter(Boolean)
          .join(" · "),
      })
    )
  );
  const find = (value: string) => containers.find((c) => c.name === value || c.id === value);
  return {
    options,
    matches: (option, query) => {
      const c = byName.get(option.value);
      return c ? containerMatches(c, query) : false;
    },
    isListed: (value) => find(value) !== undefined,
    isStopped: (value) => find(value)?.running === false,
  };
}

/**
 * The Compose services as picker options (#3784): replicas collapsed, grouped
 * under their project, a service with no running replica chipped stopped
 * (#9503). The stored value is `project/service`.
 */
function serviceOptions(containers: DockerContainerInfo[]): ContainerOptions {
  const services = composeServicesFromContainers(containers).flatMap((g) =>
    g.services.map((sv) => ({ ...sv, group: `Compose project: ${g.project}` }))
  );
  const options = services.map(
    (sv): ComboboxOption => ({
      value: sv.value,
      label: sv.service,
      chip: sv.running === 0 ? t("connection.containerList.stopped") : undefined,
      group: sv.group,
      description: `${sv.running} of ${sv.replicas} running`,
    })
  );
  return {
    options,
    matches: (option, query) => itemMatchesQuery(option, (o) => [o.value], query.trim()),
    isListed: (value) => services.some((sv) => sv.value === value),
    isStopped: (value) => services.find((sv) => sv.value === value)?.running === 0,
  };
}

/** The status line for a container list (#9505). */
function listStatus(
  list: ContainerListState,
  count: number,
  serviceMode: boolean,
  runtime: string | undefined,
  typedFallback: string
): DetectedTargetStatus {
  switch (list.status) {
    case "loading":
      return { state: "loading", text: serviceMode ? "Loading services…" : "Loading containers…" };
    case "unsupported":
      return {
        state: "unavailable",
        text: `This agent version cannot list containers — update the agent, or type ${typedFallback}.`,
      };
    case "error":
      // Listing only fails when the runtime can't be reached: name it, and
      // keep the engine's own words behind Details (#6993).
      return {
        state: "unavailable",
        text: tf("connection.containerList.unavailable", {
          heading: runtimeUnavailableHeading(runtime),
          fallback: typedFallback,
        }),
        details: list.message,
      };
    case "loaded": {
      const noun = serviceMode
        ? count === 1
          ? "service"
          : "services"
        : count === 1
          ? "container"
          : "containers";
      if (count === 0) {
        return {
          state: "empty",
          text: serviceMode
            ? `No Docker Compose services found — type ${typedFallback}.`
            : `No containers found — type ${typedFallback}.`,
        };
      }
      return { state: "found", text: `${count} ${noun} found` };
    }
  }
}

/** Props for {@link DockerContainerField}. */
interface DockerContainerFieldProps {
  field: SettingsField;
  value: unknown;
  onChange: (v: unknown) => void;
  context?: ContainerContext;
  /** The control's `id`, `aria-describedby` and invalid state from DynamicField. */
  a11y: { id: string; describedBy?: string; invalid: boolean };
  testIdBase: string;
}

/**
 * The Docker editor's container picker, on the shared detected-target picker
 * (#9505). The field stays free text — a container name or ID can always be
 * typed — and the runtime's containers open from its chevron, running first,
 * grouped by Compose project (#3425), stopped ones marked (#8757). Refresh
 * re-queries; an unreachable runtime says so on the status line with the
 * engine's words behind Details. For an agent-hosted connection the list comes
 * from the agent's host (#3424).
 *
 * The `composeService` field uses the same picker in *service mode* (#3784):
 * it lists the Compose services (replicas collapsed) and stores
 * `project/service`, resolved to a running container at connect time. A
 * stopped pick still works: connecting offers to start it (#8757, #9503).
 */
export function DockerContainerField({
  field,
  value,
  onChange,
  context,
  a11y,
  testIdBase,
}: DockerContainerFieldProps) {
  const listingEnabled = context?.listingEnabled ?? true;
  const serviceMode = field.key === "composeService";
  const typedFallback = serviceMode ? "the service as project/service" : "the container name or ID";
  const runtime = context?.runtime;
  const agentId = context?.agentId;
  const currentValue = typeof value === "string" ? value : "";
  const [list, setList] = useState<ContainerListState>({ status: "loading" });
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    if (!listingEnabled) return;
    let cancelled = false;
    setList({ status: "loading" });
    fetchContainers(runtime, agentId)
      .then((next) => {
        if (!cancelled) setList(next);
      })
      .catch((err: unknown) => {
        if (!cancelled) setList({ status: "error", message: backendErrorMessage(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [listingEnabled, runtime, agentId, refreshToken]);

  const containers = list.status === "loaded" ? list.containers : NO_CONTAINERS;
  const offered = useMemo(
    () => (serviceMode ? serviceOptions(containers) : containerOptions(containers)),
    [serviceMode, containers]
  );
  const refresh = useCallback(() => setRefreshToken((n) => n + 1), []);
  const canList = listingEnabled && list.status !== "unsupported";

  const status: DetectedTargetStatus = listingEnabled
    ? listStatus(list, offered.options.length, serviceMode, runtime, typedFallback)
    : {
        state: "unavailable",
        text: `Container listing is not available for agent connections — type ${typedFallback}.`,
      };

  return (
    <DetectedTargetPicker
      id={a11y.id}
      value={currentValue}
      onChange={(text) => onChange(text || undefined)}
      options={offered.options}
      filter={offered.matches}
      isListed={offered.isListed}
      toggleLabel={serviceMode ? "Show services" : "Show containers"}
      placeholder={field.placeholder}
      aria-required={field.required || undefined}
      aria-describedby={a11y.describedBy}
      error={a11y.invalid}
      data-testid={testIdBase}
      status={status}
      onRefresh={canList ? refresh : undefined}
      refreshLabel={serviceMode ? "Refresh service list" : "Refresh container list"}
      unlistedHint={
        serviceMode
          ? "No listed service matches — it will be used as typed."
          : "No listed container matches — it will be used as typed."
      }
    >
      {offered.isStopped(currentValue) && (
        <p className="settings-form__hint" role="status" data-testid={`${testIdBase}-stopped-hint`}>
          {t("connection.containerList.stoppedPicked")}
        </p>
      )}
    </DetectedTargetPicker>
  );
}

const NO_CONTAINERS: DockerContainerInfo[] = [];
