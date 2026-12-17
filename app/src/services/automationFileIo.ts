/**
 * Automations as files (#5818, slice 11): one export format, and one reader for
 * it and for everything older builds exported. **Pure**; the save and open
 * dialogs live in the UI.
 *
 * An export is `{ version, automations }`. A file may also hold the `macros` or
 * `workflows` list of an older build, or both (slices 6 to 8 wrote one such
 * file); their entries are converted on reading. An older build cannot read
 * `automations` and refuses the file without importing anything.
 *
 * ## A file is not trusted
 *
 * Every entry is validated (`workflowSchema.ts`) and only the keys this build
 * knows are taken: a forged marker never survives an import. Nothing is left out
 * silently, though. An entry that loses a key is reported by name, and one with a
 * step or trigger of a kind this build does not know, which it could only run
 * wrongly, is refused by name while the others are imported.
 */
import { child, isNonBlankString, isRecord } from "@/services/importEnvelope";
import { parseMacroEnvelope } from "@/services/macroIo";
import { WORKFLOW_EXPORT_VERSION, parseStepEntries } from "@/services/workflowIo";
import { KNOWN_ENTRY_KEYS, KNOWN_STEP_KINDS, KNOWN_TRIGGER_KINDS } from "@/services/workflowSchema";
import { triggerKindLabel } from "@/components/AutomationEditor/stepText";
import { referencedAutomations } from "@/services/automationRunner";
import { newId } from "@/services/transport/ids";
import { joinWords } from "@/utils/joinWords";
import { macroToAutomation, workflowToAutomation } from "@/store/slices/automationViews";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import type { AutomationTrigger } from "@/types/generated/AutomationTrigger";

/** The lists a file may hold, in the order their entries are imported. */
const LIST_KEYS = ["automations", "macros", "workflows"] as const;
type ListKey = (typeof LIST_KEYS)[number];

/** The version of the export format. */
export const AUTOMATION_FILE_VERSION = WORKFLOW_EXPORT_VERSION;

/** Serialize automations into an export file. */
export function serializeAutomations(automations: readonly Automation[]): string {
  // What an import left out, and the folder it is in here (#7907), are about
  // this library's copy, not the automation.
  const entries = automations.map(
    ({ importedInPart: _importedInPart, folderId: _folderId, ...entry }) => entry
  );
  return `${JSON.stringify({ version: AUTOMATION_FILE_VERSION, automations: entries }, null, 2)}\n`;
}

/**
 * `root` and every automation it runs, directly or through another one, so its
 * export is complete on another computer. One that does not exist is left out.
 */
export function withCalledAutomations(
  root: Automation,
  library: readonly Automation[]
): Automation[] {
  const included = new Map([[root.id, root]]);
  // A Map iterates entries added while it is walked.
  for (const automation of included.values()) {
    for (const id of referencedAutomations(automation.steps)) {
      const called = included.has(id) ? undefined : library.find((a) => a.id === id);
      if (called) included.set(id, called);
    }
  }
  return [...included.values()];
}

/** An entry of a file, under the id it has there. */
export interface ParsedEntry {
  automation: Automation;
  /** The parts of it this build does not know, which were left out: "a setting of step 2 (“later”)". */
  leftOut: string[];
}

/** What a file holds, per list. */
export interface ParsedAutomationFile {
  entries: Record<ListKey, ParsedEntry[]>;
  /** Entries of a newer build that were refused, and the kind that is not known. */
  refused: { name: string; kind: string }[];
}

/**
 * The first step or trigger kind of an entry that this build does not know, or
 * `null`. Anything else that is wrong is left to the validation.
 */
function unknownKind(raw: unknown): string | null {
  const search = (items: unknown, known: ReadonlySet<string>): string | null => {
    if (!Array.isArray(items)) return null;
    for (const item of items) {
      const kind = child(item, "kind");
      if (typeof kind === "string" && !known.has(kind)) return kind;
      for (const nested of ["then", "else", "body"]) {
        const found = search(child(item, nested), known);
        if (found !== null) return found;
      }
    }
    return null;
  };
  return (
    search(child(raw, "steps"), KNOWN_STEP_KINDS) ??
    search(child(raw, "triggers"), KNOWN_TRIGGER_KINDS)
  );
}

/**
 * What a part is and where: its key means nothing to the reader, so it says
 * "a setting of step 2 (“later”)".
 */
function partName(path: readonly (string | number)[]): string {
  const key = path[path.length - 1];
  const [list, index] = path;
  const what = (of: string) => `a setting${of} (“${key}”)`;
  if (path.length < 3 || typeof index !== "number") return what("");
  if (list === "steps") return what(` of step ${index + 1}`);
  if (list === "triggers") return what(` of trigger ${index + 1}`);
  return what(list === "parameters" ? ` of value ${index + 1}` : "");
}

/** A left-out part as {@link partName} wrote it: the key, and where. */
const PART = /^a setting(?: of (step|trigger|value) (\d+))? \(“(.*)”\)$/;

/**
 * The parts an import left out, in one count-led phrase (#6178): "2 settings from
 * a newer termiHub (“own”, “imported”) in step 2". A part this does not recognise
 * (an older wording, stored on a row) is kept as written.
 */
export function describeLeftOut(parts: readonly string[]): string {
  const parsed = parts.map((part) => PART.exec(part));
  if (parsed.length === 0 || parsed.some((m) => m === null)) return joinWords(parts);
  const keys = parsed.map((m) => `“${m![3]}”`);
  const places = [...new Set(parsed.filter((m) => m![1]).map((m) => `${m![1]} ${m![2]}`))];
  const count = `${parts.length} setting${parts.length === 1 ? "" : "s"}`;
  const where = places.length > 0 ? ` in ${joinWords(places)}` : "";
  return `${count} from a newer termiHub (${keys.join(", ")})${where}`;
}

/** The keys of `raw`, at any level, that validation took out. */
function leftOutParts(
  validated: unknown,
  raw: unknown,
  known: readonly string[] = [],
  path: readonly (string | number)[] = []
): string[] {
  if (Array.isArray(validated)) {
    return validated.flatMap((item, i) => leftOutParts(item, child(raw, i), [], [...path, i]));
  }
  if (!isRecord(validated) || !isRecord(raw)) return [];
  return Object.keys(raw).flatMap((key) => {
    if (key in validated) return leftOutParts(validated[key], raw[key], [], [...path, key]);
    return known.includes(key) ? [] : [partName([...path, key])];
  });
}

/**
 * Read a file. Throws a readable error for malformed JSON, a file of a newer
 * termiHub, one without automations, or the first malformed entry, so a bad file
 * imports nothing.
 */
export function parseAutomationFile(json: string): ParsedAutomationFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Invalid automations file: the file is not valid JSON.");
  }
  const file = isRecord(parsed) ? parsed : {};
  const version = file.version;
  if (typeof version === "number" && version > AUTOMATION_FILE_VERSION) {
    throw new Error(
      "The file was exported by a newer version of termiHub. Update termiHub to import it."
    );
  }
  if (!LIST_KEYS.some((key) => key in file)) {
    throw new Error("Invalid automations file: it holds no automations.");
  }

  const refused: ParsedAutomationFile["refused"] = [];
  /** A list without the entries of a newer build. */
  const readable = (key: ListKey): unknown => {
    const list = file[key];
    if (!Array.isArray(list)) return list;
    return list.filter((raw: unknown) => {
      const kind = unknownKind(raw);
      const name = child(raw, "name");
      // Without a name there is nothing to refuse it by: the validation says so.
      if (kind === null || !isNonBlankString(name)) return true;
      refused.push({ name, kind });
      return false;
    });
  };
  const read = <T extends { name: string }>(
    key: ListKey,
    parse: (text: string) => T[],
    convert: (entry: T) => Automation
  ): ParsedEntry[] => {
    if (!(key in file)) return [];
    const list = readable(key);
    return parse(JSON.stringify({ version, [key]: list })).map((entry, i) => ({
      automation: convert(entry),
      leftOut: leftOutParts(entry, child(list, i), KNOWN_ENTRY_KEYS),
    }));
  };
  const entries = {
    automations: read(
      "automations",
      (t) => parseStepEntries(t, "automations"),
      workflowToAutomation
    ),
    macros: read("macros", parseMacroEnvelope, macroToAutomation),
    workflows: read("workflows", (t) => parseStepEntries(t, "workflows"), workflowToAutomation),
  };
  return { entries, refused };
}

/** One imported automation, and what the user should know about it. */
export interface ImportedEntry {
  automation: Automation;
  /** The parts this build does not know, which were left out. */
  leftOut: string[];
  /** The triggers it arrives with, hotkeys included; they are off. */
  triggersOff: string[];
  /** It has a "Run local process" step, which needs the experimental switch. */
  localProcess: boolean;
  /** The script files it asked to read; the references were removed. */
  removedScriptPaths: string[];
  /**
   * It runs automations the file does not hold: the name of the one of this
   * library with that very id, or `null`.
   */
  outside: (string | null)[];
  /** The name in the file, when that was taken and it was imported as a copy. */
  renamedFrom?: string;
  /** It took the place of the automation of this library with its name (#6224). */
  replaced?: true;
  /**
   * The automations of the file it runs that were skipped: it runs the one of
   * this library with that name instead (#6224).
   */
  runsKept?: string[];
}

/**
 * What to do with an automation of a file whose name is already in the library
 * (#6224): add it as a copy with "(imported)" in its name (the default, which
 * changes nothing), leave it out, or put it in the place of the one there.
 */
export type ExistingChoice = "copy" | "skip" | "replace";

/** A name of a file that is already in the library. */
export interface ImportConflict {
  name: string;
  /** The automation of the library with that name; the one a replace overwrites. */
  existingId: string;
}

/** The names of a file that are already in `library`, each once, in file order. */
export function importConflicts(
  file: ParsedAutomationFile,
  library: readonly Automation[]
): ImportConflict[] {
  const conflicts = new Map<string, ImportConflict>();
  for (const { automation } of LIST_KEYS.flatMap((key) => file.entries[key])) {
    const existing = library.find((a) => a.name === automation.name);
    if (existing && !conflicts.has(automation.name)) {
      conflicts.set(automation.name, { name: automation.name, existingId: existing.id });
    }
  }
  return [...conflicts.values()];
}

/** What an import brought in. */
export interface AutomationImport {
  /** The automations to save, in file order. */
  automations: Automation[];
  /** The same, each with what to know about it. */
  entries: ImportedEntry[];
  /** Entries of a newer build that were not imported, and the kind not known. */
  refused: { name: string; kind: string }[];
  /** The names the user chose to skip because they exist already (#6224). */
  skipped: string[];
}

/** A trigger in the dialog's words: "Hotkey F9", "On connect". */
function triggerName(trigger: AutomationTrigger): string {
  const label = triggerKindLabel(trigger.kind);
  return trigger.kind === "hotkey" && trigger.binding ? `${label} ${trigger.binding}` : label;
}

/** `name`, or `name (imported)`, `name (imported 2)`, … when it is taken. */
function importedName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  let candidate = `${name} (imported)`;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${name} (imported ${n})`;
  return candidate;
}

/** Rebuild a step list, nested steps included. */
function mapSteps(
  steps: readonly AutomationStep[],
  map: (step: AutomationStep) => AutomationStep
): AutomationStep[] {
  return steps.map((step) => {
    const next = map(step);
    if (next.kind === "conditional") {
      const then = mapSteps(next.then, map);
      return next.else ? { ...next, then, else: mapSteps(next.else, map) } : { ...next, then };
    }
    return next.kind === "loop" ? { ...next, body: mapSteps(next.body, map) } : next;
  });
}

/** Whether a step list holds a "Run local process" step, nested ones included. */
function hasLocalProcess(steps: readonly AutomationStep[]): boolean {
  let found = false;
  mapSteps(steps, (step) => {
    if (step.kind === "run-local-process") found = true;
    return step;
  });
  return found;
}

/**
 * Make a file's automations part of `library`:
 *
 * - a fresh id, so nothing is overwritten; a name that is taken becomes "… (imported)".
 *   `choices` may say otherwise per taken name (#6224): "skip" leaves the entry out,
 *   "replace" puts it in the place of the library's automation of that name, under
 *   that one's id, so what runs it or is bound to it keeps working. One automation
 *   is replaced once: a second entry of that name is a copy;
 * - steps that run an automation of the file run its imported copy, or the
 *   library's one of a replaced or skipped entry. A step that runs one the file
 *   does not hold keeps its id and is reported: it is never matched by name;
 * - triggers, hotkeys included, are switched off (#5818): a file never decides
 *   what starts by itself;
 * - a script file to read from disk is removed (#4310): a file never
 *   decides which local file is typed into a terminal;
 * - the backend stamps the dates.
 */
export function prepareAutomationImport(
  file: ParsedAutomationFile,
  library: readonly Automation[],
  generateId: () => string = () => newId("automation"),
  choices: Readonly<Record<string, ExistingChoice>> = {}
): AutomationImport {
  const entries = LIST_KEYS.flatMap((key) => file.entries[key]);
  const existing = new Map(importConflicts(file, library).map((c) => [c.name, c.existingId]));
  const replacedIds = new Set<string>();
  /** Where each entry goes: a fresh id, the id it replaces, or the one it was skipped for. */
  const targets = entries.map(({ automation: { name } }) => {
    const id = generateId();
    const there = existing.get(name);
    const choice = there === undefined ? "copy" : (choices[name] ?? "copy");
    if (there !== undefined && choice === "skip") return { kind: "skip" as const, id: there };
    if (there !== undefined && choice === "replace" && !replacedIds.has(there)) {
      replacedIds.add(there);
      return { kind: "replace" as const, id: there };
    }
    return { kind: "copy" as const, id };
  });
  // The first entry with an id keeps it, as in the migration.
  const copies = new Map<string, { id: string; skipped?: string }>();
  entries.forEach(({ automation: { id, name } }, i) => {
    if (id === "" || copies.has(id)) return;
    const target = targets[i];
    copies.set(id, target.kind === "skip" ? { id: target.id, skipped: name } : { id: target.id });
  });

  const names = new Set(library.map((a) => a.name));
  const result: AutomationImport = {
    automations: [],
    entries: [],
    refused: file.refused,
    skipped: [],
  };
  entries.forEach(({ automation: entry, leftOut }, i) => {
    const target = targets[i];
    if (target.kind === "skip") {
      if (!result.skipped.includes(entry.name)) result.skipped.push(entry.name);
      return;
    }
    const name = target.kind === "replace" ? entry.name : importedName(entry.name, names);
    names.add(name);
    const outside = new Set<string | null>();
    const runsKept = new Set<string>();
    const removedScriptPaths: string[] = [];
    const steps = mapSteps(entry.steps, (step) => {
      if (step.kind === "run-automation") {
        const copy = copies.get(step.automationId);
        if (copy) {
          if (copy.skipped !== undefined) runsKept.add(copy.skipped);
          return { ...step, automationId: copy.id };
        }
        if (step.automationId !== "") {
          outside.add(library.find((a) => a.id === step.automationId)?.name ?? null);
        }
      }
      if (step.kind === "run-script" && step.sourcePath !== undefined) {
        const { sourcePath, ...rest } = step;
        removedScriptPaths.push(sourcePath);
        return rest;
      }
      return step;
    });

    const { triggersEnabled: _armed, ...kept } = entry;
    const automation: Automation = {
      ...kept,
      id: target.id,
      name,
      steps,
      createdAt: "",
      updatedAt: "",
    };
    if (automation.triggers.length > 0) automation.triggersEnabled = false;
    // Its row says so until the user has looked at it and saved it.
    if (leftOut.length > 0) automation.importedInPart = leftOut;
    result.automations.push(automation);
    result.entries.push({
      automation,
      leftOut,
      triggersOff: automation.triggers.map(triggerName),
      localProcess: hasLocalProcess(steps),
      // Its name was taken: it is a copy under another name (live review files-1).
      ...(name !== entry.name ? { renamedFrom: entry.name } : {}),
      ...(target.kind === "replace" ? { replaced: true as const } : {}),
      ...(runsKept.size > 0 ? { runsKept: [...runsKept] } : {}),
      removedScriptPaths,
      outside: [...outside],
    });
  });
  return result;
}
