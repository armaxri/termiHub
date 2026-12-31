/**
 * One vocabulary for "something needs your attention" (#6901).
 *
 * Every place that says something waits for the user uses the same two tones
 * and the same words, so a dot means the same thing in the status bar, on the
 * activity bar, on the gear button and on a sidebar row:
 *
 * - **notice** (amber, `--color-notice`): something is offered or waits for a
 *   step, such as an update, a download in progress or a restart that is left;
 * - **error** (red, `--color-error`): something failed, or the update is a
 *   security update.
 *
 * Where each shows (written down in `docs/copy-style.md`, "Needs attention"):
 *
 * - an **activity-bar count badge**: items inside that view need action
 *   (Plugins: the plugins the status-bar plugins chip says, error when one
 *   failed or crashed, notice when they are only blocked or have an update,
 *   #9853; Network tools: monitors down, error; Services: services that
 *   need a look, error when one failed, notice otherwise;
 *   Connections: remote agents whose connection failed, error, #7128;
 *   Automations: runs that failed since the History was last open, plus the
 *   schedules that are on but blocked, error when a run failed and notice
 *   when they are only blocked, #9496);
 * - a **gear dot**: an app-level step is pending (app update available,
 *   downloading or ready to restart); the gear menu's "Updates" item repeats it;
 * - a **status-bar chip** carries the one `AttentionMark` of the same tone
 *   (#9495: the red octagon for error, the amber triangle for notice, so the
 *   tones differ by shape too), and its accessible name says the count; the
 *   activity-bar badge and the gear draw the same mark;
 * - a **Settings nav dot** marks the page where the step is done (#7141):
 *   Passwords while the keychain can't be reached or no storage was chosen,
 *   Updates while the gear has its dot, Plugins while plugin updates wait,
 *   Keyboard while two shortcuts share a key (#8910).
 */
import type { UpdateChip } from "@/components/StatusBar/updateChipState";
import type { CredentialStoreStatusInfo } from "@/types/credential";
import { tf } from "@/i18n/catalog";
import { countOf, countsByState, type StateCount } from "@/utils/joinWords";
import { credentialStoreName } from "@/utils/platform";
import { serviceCountLabel, type ServiceModel } from "@/utils/serviceModel";

/** The two attention tones: offered or waiting (notice), failed (error). */
export type AttentionTone = "notice" | "error";

/** What needs attention: its tone and the words its dot and name say. */
export interface Attention {
  tone: AttentionTone;
  /** The accessible name of its dot ("Update available"). */
  label: string;
}

/**
 * The Services dot for the health of the services that need a look or
 * reconnect (#6901, #7091): red when one has an error, amber when one runs
 * but fails (#8499), is not reachable, waits or reconnects, none otherwise.
 */
export function servicesAttentionTone(healths: readonly string[]): AttentionTone | null {
  if (healths.includes("error")) return "error";
  return healths.length > 0 ? "notice" : null;
}

/** What needs a look, in the order the Services list counts it. */
const SERVICE_LOOKS = ["error", "failing", "notKnown", "waiting"] as const;

/**
 * Each kind of what needs a look by the word its rows and the list's counts
 * use, the most urgent first: ["1 error", "2 offline"] (#6217).
 */
export function serviceLookLabels(
  models: readonly Pick<ServiceModel, "health" | "state">[]
): string[] {
  return SERVICE_LOOKS.filter((id) => models.some((model) => model.health === id)).map((id) =>
    serviceCountLabel(id, models)
  );
}

/** A count badge: how many, its tone, and what the button's name adds. */
export interface CountAttention extends Attention {
  count: number;
}

/**
 * The Services activity-bar badge for the services that need a look (#7091):
 * their number, red when one failed and amber otherwise, and the words the
 * button's name adds ("1 error, 2 offline"). `null` when none does.
 */
export function servicesBadge(
  models: readonly Pick<ServiceModel, "health" | "state">[]
): CountAttention | null {
  const tone = servicesAttentionTone(models.map((model) => model.health));
  if (!tone) return null;
  return { count: models.length, tone, label: serviceLookLabels(models).join(", ") };
}

/** What the status-bar Services chip counts (#6063, #6117, #8756). */
export interface ServiceChipCounts {
  /** Running tunnels. */
  tunnels: number;
  /** Running file servers. */
  servers: number;
  reconnecting: number;
  /** The services that need a look (#6217): their words come from their rows. */
  attention: readonly Pick<ServiceModel, "health" | "state">[];
}

/** "2 errors" → 2 and "errors": a count label split at its number. */
function splitCount(label: string): StateCount {
  const match = /^(\d+)\s+(.+)$/.exec(label);
  const word = match ? match[2] : label;
  // "error" is a noun of its own: "1 service error", not "1 services error".
  return { count: match ? Number(match[1]) : 0, word, nounWord: /^errors?$/.test(word) };
}

/**
 * The status-bar Services chip's words (#8756): every count names what it
 * counts, the noun once up front. Running ones by their kind when there is
 * one kind ("2 tunnels running", "1 file server running"), else "3 services
 * running"; then what reconnects and what needs a look by its rows' word
 * ("2 services running · 1 error"). With nothing running, the first count
 * names the services: "1 service error · 2 offline". Empty when there is
 * nothing to count.
 */
export function servicesChipText({
  tunnels,
  servers,
  reconnecting,
  attention,
}: ServiceChipCounts): string {
  const running = tunnels + servers;
  const noun =
    running === 0 || (tunnels > 0 && servers > 0)
      ? ["service", "services"]
      : tunnels > 0
        ? ["tunnel", "tunnels"]
        : ["file server", "file servers"];
  const looks = SERVICE_LOOKS.filter((id) => attention.some((model) => model.health === id)).map(
    (id) => splitCount(serviceCountLabel(id, attention))
  );
  return countsByState(
    [{ count: running, word: "running" }, { count: reconnecting, word: "reconnecting" }, ...looks],
    noun[0],
    noun[1]
  ).join(" · ");
}

/**
 * The number a shrunk status-bar chip keeps (#9915): the count its attention
 * mark is about, red things beside the red mark and amber things beside the
 * amber one. `undefined` when there is no mark: the chip keeps its leading
 * number. A chip's first count is often the healthy one ("3 agents connected ·
 * 1 failed"), and "3" beside a red mark reads as "3 failed".
 */
function markedCount(error: number, notice: number): number | undefined {
  if (error > 0) return error;
  return notice > 0 ? notice : undefined;
}

/**
 * The Services chip's short-form number (#9915): the services with an error
 * beside the red mark, else the ones that need a look or reconnect beside the
 * amber one. `healths` are those of the services the mark is about, as
 * {@link servicesAttentionTone} reads them.
 */
export function servicesChipShortCount(healths: readonly string[]): number | undefined {
  const errors = healths.filter((health) => health === "error").length;
  return markedCount(errors, healths.length);
}

/** What the monitoring attention chip counts (#9206, #9915). */
export interface MonitoringChipCounts {
  /** Background hosts that are critical (red). */
  criticalHosts: number;
  /** Background hosts whose monitor went offline (amber). */
  warningHosts: number;
  /** HTTP monitors that are down (red). */
  downMonitors: number;
}

/**
 * The monitoring attention chip's short-form number (#9915): the critical
 * hosts and the down monitors beside the red mark, else the hosts in doubt
 * beside the amber one. "2 hosts need a look · 1 monitor down" shrinks to 1.
 */
export function monitoringChipShortCount({
  criticalHosts,
  warningHosts,
  downMonitors,
}: MonitoringChipCounts): number | undefined {
  return markedCount(criticalHosts + downMonitors, warningHosts);
}

/** "1 agent" / "3 agents". */
function agentCount(count: number): string {
  return countOf(count, "agent");
}

/** "1 agent failed" / "2 agents failed": what the Connections badge says (#7128). */
function agentsFailedLabel(count: number): string {
  return `${agentCount(count)} failed`;
}

/**
 * The Connections activity-bar badge for the remote agents whose connection
 * failed and that the user has not seen yet (#7128): their number, always red.
 * `null` when none.
 */
export function agentsBadge(failed: number): CountAttention | null {
  return failed > 0 ? { count: failed, tone: "error", label: agentsFailedLabel(failed) } : null;
}

/**
 * The Automations activity-bar badge (#9496): the runs that failed and the
 * user has not seen in the History yet, plus the schedules that are on but
 * blocked. Red when a run failed, amber when they are only blocked; the
 * button's name says each ("1 run failed, 1 schedule blocked"). `null` when
 * there is neither.
 */
export function automationsBadge(failed: number, blocked: number): CountAttention | null {
  if (failed + blocked === 0) return null;
  const said = [
    ...(failed > 0 ? [`${countOf(failed, "run")} failed`] : []),
    ...(blocked > 0 ? [`${countOf(blocked, "schedule")} blocked`] : []),
  ];
  return {
    count: failed + blocked,
    tone: failed > 0 ? "error" : "notice",
    label: said.join(", "),
  };
}

/** What the status-bar agents chip counts (#1347, #7128). */
export interface AgentChipCounts {
  connected: number;
  reconnecting: number;
  failed: number;
  /** Connected agents with an update (#1347). */
  updates: number;
  /**
   * Connected agents that do not work with this termiHub until they are
   * updated (#8268): counted among the updates, red, and named "required".
   */
  requiredUpdates?: number;
}

/** The agents chip's words, its accessible name and its dot. */
export interface AgentChipCopy {
  text: string;
  label: string;
  tone: AttentionTone | null;
}

/**
 * The status-bar agents chip (#1347, #7128, #8524): connected agents, and also
 * the ones that reconnect or whose connection failed, so a dropped agent never
 * makes the chip go quiet. One state names the agents ("2 agents", "1 agent
 * failed", "1 agent reconnecting"); a mix names each count by its state and the
 * agents once, up front, as the Services chip does ("1 agent connected · 2
 * failed", #8756), so no count reads as the total or as a bare number.
 * Red when one failed or needs an update before it works (#8268), amber while
 * one reconnects or an update waits. `null` when there is no agent to speak of.
 */
export function agentsChipCopy({
  connected,
  reconnecting,
  failed,
  updates: available,
  requiredUpdates = 0,
}: AgentChipCounts): AgentChipCopy | null {
  if (connected + reconnecting + failed === 0) return null;
  const click = " — click to open Connections";
  const updates = available + requiredUpdates;
  const tone: AttentionTone | null =
    failed > 0 || requiredUpdates > 0 ? "error" : reconnecting > 0 || updates > 0 ? "notice" : null;
  // "1 update required", "1 update available": a required one first (#8268).
  const updatesSaid = [
    ...(requiredUpdates > 0 ? [`${updateCount(requiredUpdates)} required`] : []),
    ...(available > 0 ? [updatesAvailableLabel(available)] : []),
  ];
  if (reconnecting === 0 && failed === 0) {
    const agents = agentCount(connected);
    return updates > 0
      ? {
          text: `${agents} · ${updateCount(updates)}`,
          label: `${agents} · ${updatesSaid.join(", ")}${click}`,
          tone,
        }
      : { text: agents, label: `${agents} connected${click}`, tone };
  }
  // Each count with the state it counts, the noun once up front, in the bar
  // and in the name alike: "1 agent connected · 2 failed" (#8756).
  const said = countsByState(
    [
      { count: connected, word: "connected" },
      { count: reconnecting, word: "reconnecting" },
      { count: failed, word: "failed" },
    ],
    "agent"
  );
  return {
    text: [...said, ...(updates > 0 ? [updateCount(updates)] : [])].join(" · "),
    label: `${[...said, ...updatesSaid].join(", ")}${click}`,
    tone,
  };
}

/**
 * The agents chip's short-form number (#9915): the failed agents and those
 * that need an update before they work beside the red mark, else the ones that
 * reconnect or have an update beside the amber one. "3 agents connected · 1
 * failed" shrinks to 1; a chip without a mark keeps its leading number.
 */
export function agentsChipShortCount({
  reconnecting,
  failed,
  updates,
  requiredUpdates = 0,
}: AgentChipCounts): number | undefined {
  return markedCount(failed + requiredUpdates, reconnecting + updates);
}

/**
 * The status-bar schedule chip's blocked count (#8539). A blocked schedule is
 * also on, so the chip counts each schedule once: "1 schedule blocked" when
 * every schedule that is on is blocked, otherwise "1 of 3 schedules blocked",
 * never "1 schedule blocked · 1 on", which reads as two schedules. `word` is
 * the state's word as the chip shows it ("blocked").
 */
export function schedulesBlockedCount(blocked: number, enabled: number, word: string): string {
  return blocked >= enabled
    ? `${countOf(blocked, "schedule")} ${word}`
    : `${blocked} of ${countOf(enabled, "schedule")} ${word}`;
}

/** "1 update" / "3 updates". */
export function updateCount(count: number): string {
  return countOf(count, "update");
}

/** "1 update available" / "3 updates available": what a count badge says. */
export function updatesAvailableLabel(count: number): string {
  return `${updateCount(count)} available`;
}

/**
 * The app-level attention for the update chip (#6899), or `null` when there is
 * nothing to do (no update, or a skipped version). The gear button and its
 * "Updates" item show this; the status-bar chip shows the same dot.
 */
export function appUpdateAttention(chip: UpdateChip | null): Attention | null {
  if (!chip?.dot) return null;
  switch (chip.kind) {
    case "downloading":
      return { tone: chip.dot, label: "Update downloading" };
    case "ready":
      return { tone: chip.dot, label: "Restart to update" };
    default:
      return {
        tone: chip.dot,
        label: chip.dot === "error" ? "Security update available" : "Update available",
      };
  }
}

/**
 * The keychain's attention (#7074): amber while the OS keychain can't be
 * reached, so saved passwords can't be read or saved; `null` while it works or
 * another store is active.
 */
export function keychainAttention(
  status: CredentialStoreStatusInfo | null | undefined
): Attention | null {
  if (status?.mode !== "os_keychain" || status.status !== "unavailable") return null;
  // "Credential Manager unavailable" on Windows, "Keyring unavailable" on Linux (#7183).
  return {
    tone: "notice",
    label: tf("statusBar.keychain.unavailable", { name: credentialStoreName().short }),
  };
}

/**
 * The Passwords page's attention (#7141): the keychain can't be reached, or no
 * password storage was chosen yet (#5187). `null` otherwise.
 */
export function passwordsAttention(
  status: CredentialStoreStatusInfo | null | undefined
): Attention | null {
  const keychain = keychainAttention(status);
  if (keychain) return keychain;
  // `credentialStorageNeedsChoice`, without pulling the store into this module.
  return status?.mode === "none" && status.storageChosen === false
    ? { tone: "notice", label: "Password storage not chosen" }
    : null;
}

/** What the Settings nav marks (#7141): its pages that wait for a step. */
export interface SettingsNavAttentionSources {
  credentialStatus: CredentialStoreStatusInfo | null | undefined;
  updateChip: UpdateChip | null;
  pluginUpdates: number;
  /** How many shortcuts share a key with another one (#8910). */
  keyboardCollisions?: number;
}

/**
 * The Settings nav dots by category id (#7141), from the same sources as the
 * status bar and the gear: Passwords ({@link passwordsAttention}), Updates
 * ({@link appUpdateAttention}) and Plugins (plugin updates waiting, amber);
 * Keyboard while shortcuts share a key (amber, #8910).
 */
export function settingsNavAttention({
  credentialStatus,
  updateChip,
  pluginUpdates,
  keyboardCollisions = 0,
}: SettingsNavAttentionSources): Partial<Record<string, Attention>> {
  const marks: Partial<Record<string, Attention>> = {};
  const passwords = passwordsAttention(credentialStatus);
  if (passwords) marks.security = passwords;
  const update = appUpdateAttention(updateChip);
  if (update) marks.updates = update;
  if (pluginUpdates > 0) {
    marks.plugins = { tone: "notice", label: updatesAvailableLabel(pluginUpdates) };
  }
  if (keyboardCollisions > 0) {
    marks.keyboard = {
      tone: "notice",
      label: `${countOf(keyboardCollisions, "shortcut")} share a key`,
    };
  }
  return marks;
}
