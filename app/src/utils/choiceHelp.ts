/**
 * What the bare-word choices in connection and agent forms mean, in plain words
 * (#6036): the sibling of `tunnelTypeHelp.ts` and `shareTypeHelp.ts`, with the
 * same shape. Each choice has a short summary for the line under it or its
 * card, and three lines for its help: what it is, how it works, when to pick it.
 *
 * Serial parity and flow control, the VNC encoding, the RDP security, the
 * remote desktop's scale mode, resolution and monitors (#9448) and the SSH
 * sign-in method come from the backends' settings schemas, so they are
 * looked up by the field key ({@link schemaChoiceTopic}); the jump host and
 * agent binary sources are asked by their own editors.
 */
import { t, tf, type MessageId } from "@/i18n/catalog";

/** The values of each choice, in the order its control lists them. */
export const CHOICE_VALUES = {
  parity: ["none", "odd", "even"],
  flowControl: ["none", "hardware", "software"],
  preferredEncoding: ["zrle", "raw"],
  securityMode: ["auto", "nla", "tls"],
  scaleMode: ["fit", "pixel", "match"],
  resolutionMode: ["server", "dynamic", "fixed"],
  monitors: ["single", "all", "custom"],
  sshAuthMethod: ["key", "password", "agent", "keyboard-interactive"],
  jumpHostSource: ["saved", "inline"],
  agentBinarySource: ["github", "branch", "local"],
} as const;

/** One choice explained by this module. */
export type ChoiceTopic = keyof typeof CHOICE_VALUES;
/** A value of `T`. */
export type ChoiceValue<T extends ChoiceTopic> = (typeof CHOICE_VALUES)[T][number];

type Part = "summary" | "lead" | "how" | "example";
type ChoiceKey = { [T in ChoiceTopic]: `choice.${T}.${ChoiceValue<T>}.${Part}` }[ChoiceTopic];
// Every key this module builds is a catalog message: fails to compile otherwise.
const KEYS_ARE_MESSAGES: (key: ChoiceKey) => MessageId = (key) => key;

/** The explanation of one value of a choice. */
export interface ChoiceHelp {
  /** A short phrase for the line under the choice or its card; no full stop. */
  summary: string;
  /** What it is, how it works, when to pick it: one sentence each. */
  lines: readonly [lead: string, how: string, example: string];
}

/** The choices whose values come from a settings schema field of this key. */
const SCHEMA_TOPICS: ReadonlySet<string> = new Set<ChoiceTopic>([
  "parity",
  "flowControl",
  "preferredEncoding",
  "securityMode",
  "scaleMode",
  "resolutionMode",
  "monitors",
]);

/**
 * The choice a settings schema field explains, or `undefined` for any other
 * field. `optionValues` tells choices that share a key apart: an
 * `authMethod` that offers `key` is the SSH sign-in method (#7899), while
 * telnet's Login choice of the same key means something else.
 */
export function schemaChoiceTopic(
  fieldKey: string,
  optionValues: readonly string[] = []
): ChoiceTopic | undefined {
  if (fieldKey === "authMethod") {
    return optionValues.includes("key") ? "sshAuthMethod" : undefined;
  }
  return SCHEMA_TOPICS.has(fieldKey) ? (fieldKey as ChoiceTopic) : undefined;
}

/**
 * Explain `value` of `topic`, or `undefined` for a value this module does not
 * know (a newer backend's option keeps its bare label).
 */
export function choiceHelp(topic: ChoiceTopic, value: string): ChoiceHelp | undefined {
  const values: readonly string[] = CHOICE_VALUES[topic];
  if (!values.includes(value)) return undefined;
  const key = (part: Part) => t(KEYS_ARE_MESSAGES(`choice.${topic}.${value}.${part}` as ChoiceKey));
  return { summary: key("summary"), lines: [key("lead"), key("how"), key("example")] };
}

/**
 * What an agent binary source's line under it says (#7879): its summary, but
 * a dev build's GitHub download names the dev channel (`develop`, `main`) it
 * installs from instead of "the released agent".
 */
export function agentBinarySourceSummary(
  value: ChoiceValue<"agentBinarySource">,
  devChannel: string | null
): string {
  if (value === "github" && devChannel) {
    return tf("choice.agentBinarySource.github.devSummary", { channel: devChannel });
  }
  return choiceHelp("agentBinarySource", value)!.summary;
}

/**
 * How far an agent binary source is trusted, said before it is picked (#7879):
 * the download is signed and checked (against the dev key in a dev build, whose
 * channel it names), a branch build is not signed and installs an Unverified
 * agent, and a local file is verified only with a `.sig` file next to it.
 */
export function agentBinarySourceTrust(
  value: ChoiceValue<"agentBinarySource">,
  devChannel: string | null
): string {
  switch (value) {
    case "github":
      return devChannel
        ? tf("choice.agentBinarySource.github.devTrust", { channel: devChannel })
        : t("choice.agentBinarySource.github.trust");
    case "branch":
      return t("choice.agentBinarySource.branch.trust");
    case "local":
      return t("choice.agentBinarySource.local.trust");
  }
}
