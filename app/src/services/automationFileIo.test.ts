import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Automation } from "@/types/generated/Automation";
import type { AutomationFolder } from "@/types/generated/AutomationFolder";
import type { AutomationStep } from "@/types/generated/AutomationStep";
import {
  describeLeftOut,
  AUTOMATION_FILE_VERSION,
  importConflicts,
  parseAutomationFile,
  prepareAutomationImport,
  serializeAutomations,
  withCalledAutomations,
  type AutomationImport,
  type ExistingChoice,
} from "./automationFileIo";
import { folderPath, folderPaths } from "@/utils/folderTree";
import { MACRO_EXPORT_VERSION } from "./macroIo";

const TESTDATA = join(__dirname, "../../src-tauri/src/automations/testdata");
const testdata = (file: string) => readFileSync(join(TESTDATA, file), "utf8");
const golden = ["legacy.expected.json", "collision.expected.json"].map(
  (file) => (JSON.parse(testdata(file)) as { automations: Automation[] }).automations
);

function automation(over: Partial<Automation> = {}): Automation {
  return {
    id: "a",
    name: "Deploy",
    tags: [],
    steps: [{ kind: "send-command", command: "make" }],
    triggers: [],
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    ...over,
  };
}

const runs = (automationId: string): AutomationStep => ({ kind: "run-automation", automationId });

/** Import a file's text into `library`, with ids n1, n2, … */
function importInto(
  library: Automation[],
  file: unknown,
  choices: Record<string, ExistingChoice> = {}
): AutomationImport {
  let n = 0;
  const json = typeof file === "string" ? file : JSON.stringify(file);
  return prepareAutomationImport(parseAutomationFile(json), library, () => `n${++n}`, choices);
}
const importFile = (file: unknown) => importInto([], file);
const exported = (...automations: Automation[]) => serializeAutomations(automations);

/** Every field of every kind. */
const EVERYTHING = {
  id: "all",
  name: "Everything",
  description: "every field",
  tags: ["ops"],
  steps: [
    {
      kind: "type-keys",
      chunks: [
        { data: "\u001b[200~grüße\r\n🚀\u001b[201~", delayMs: 0 },
        { data: "\u0003", delayMs: 1500 },
      ],
      timing: "fixed",
      fixedDelayMs: 25,
      recorded: true,
      continueOnError: true,
      retry: { count: 2, delayMs: 10, backoff: "exponential" },
    },
    { kind: "type-keys", chunks: [{ data: "x", delayMs: 3 }], timing: "instant" },
    { kind: "send-command", command: "echo ${env}" },
    { kind: "run-script", script: "a\nb", perLineDelayMs: 5 },
    { kind: "wait", delayMs: 10 },
    { kind: "wait-for-user", message: "Type your password" },
    { kind: "run-local-process", program: "echo", args: ["hi"] },
    { kind: "wait-for-output", pattern: "\\$ $", isRegex: true, timeoutMs: 5000 },
    {
      kind: "conditional",
      condition: { left: "${env}", op: "eq", right: "prod" },
      then: [
        {
          kind: "loop",
          loop: { kind: "while", condition: { left: "1", op: "lt", right: "3" } },
          body: [{ kind: "wait", delayMs: 1 }],
        },
      ],
      else: [{ kind: "loop", loop: { kind: "count", count: 2 }, body: [runs("all")] }],
    },
  ],
  triggers: [
    { kind: "on-connect", connectionIds: ["c"] },
    { kind: "hotkey", binding: "Ctrl+Alt+D" },
    { kind: "on-disconnect", connectionIds: ["c"], when: "any" },
    {
      kind: "on-output-match",
      connectionIds: ["c"],
      pattern: "ERROR",
      isRegex: false,
      cooldownMs: 1000,
      maxFiresPerSession: 4,
    },
  ],
  parameters: [
    { name: "env", label: "Env", type: "enum", default: "dev", required: true, options: ["dev"] },
    { name: "n", type: "number" },
  ],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
} as unknown as Automation;

/** What was left out, with whose it is. */
const leftOut = (result: AutomationImport) =>
  result.entries.flatMap((e) => e.leftOut.map((part) => [e.automation.name, part]));
/** What runs an automation the file does not hold. */
const outside = (result: AutomationImport) =>
  result.entries.flatMap((e) => e.outside.map((runs) => ({ name: e.automation.name, runs })));

describe("export → import", () => {
  it("is one versioned list", () => {
    const json = exported(automation());
    expect(JSON.parse(json)).toEqual({ version: 1, automations: [automation()] });
    expect(json.endsWith("\n")).toBe(true);
    expect(AUTOMATION_FILE_VERSION).toBe(MACRO_EXPORT_VERSION);
  });

  it("loses nothing: every field, every nested step, every byte", () => {
    const [copy] = importFile(exported(EVERYTHING)).automations;
    const expected = JSON.parse(JSON.stringify(EVERYTHING));
    expected.steps[8].else[0].body[0].automationId = "n1"; // runs its own copy
    expect(leftOut(importFile(exported(EVERYTHING)))).toEqual([]);
    expect(copy).toEqual({
      ...expected,
      id: "n1",
      triggersEnabled: false,
      createdAt: "",
      updatedAt: "",
    });
  });

  it.each(golden.map((list, i) => [i, list] as const))(
    "keeps what the app stores (golden file %i)",
    (_i, list) => {
      const result = importFile(exported(...list));
      const ids = new Map(list.map((a, i) => [a.id, `n${i + 1}`]));
      // Its own copies, and no script file: an import never reads one unasked.
      const repointed = JSON.parse(JSON.stringify(list), (key, value: unknown) =>
        key === "sourcePath"
          ? undefined
          : key === "automationId"
            ? (ids.get(String(value)) ?? value)
            : value
      ) as Automation[];
      result.automations.forEach((copy, i) => {
        const { legacy: _legacy, ...stored } = repointed[i];
        expect(copy).toMatchObject({ steps: stored.steps, triggers: stored.triggers });
        expect(copy.parameters).toEqual(stored.parameters);
        expect(copy.tags).toEqual(stored.tags);
        expect(copy.description).toBe(stored.description);
        expect(copy).not.toHaveProperty("legacy");
      });
      expect(result.automations).toHaveLength(list.length);
    }
  );

  it("survives a second round trip unchanged", () => {
    const [first] = importFile(exported(EVERYTHING)).automations;
    const [second] = importFile(exported(first)).automations;
    expect({ ...second, name: "" }).toEqual({ ...first, name: "" });
  });
});

describe("withCalledAutomations", () => {
  it("takes every automation it runs, once", () => {
    const a = automation({ id: "a", steps: [runs("b"), runs("gone")] });
    const b = automation({
      id: "b",
      steps: [
        { kind: "loop", loop: { kind: "count", count: 2 }, body: [runs("c")] },
        runs("a"), // a cycle ends
      ],
    });
    const c = automation({ id: "c" });
    const other = automation({ id: "other" });
    expect(withCalledAutomations(a, [other, c, b, a]).map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(withCalledAutomations(other, [a, b, c, other])).toEqual([other]);
  });
});

describe("files of older builds", () => {
  const macro = {
    id: "m1",
    name: "Login",
    description: "logs in",
    tags: ["ops"],
    steps: [
      { data: "sudo -v", delayMs: 0 },
      { data: "\r", delayMs: 250 },
    ],
    createdAt: "2025-01-01T00:00:00Z",
    updatedAt: "",
  };
  const workflow = {
    id: "w1",
    name: "Release",
    tags: [],
    steps: [
      { kind: "run-macro", macroId: "m1", continueOnError: true },
      {
        kind: "conditional",
        condition: { left: "a", op: "eq", right: "a" },
        then: [
          {
            kind: "loop",
            loop: { kind: "count", count: 1 },
            body: [{ kind: "run-macro", macroId: "m1" }],
          },
        ],
      },
    ],
    triggers: [{ kind: "manual" }, { kind: "on-connect", connectionIds: ["c"] }],
    parameters: [{ name: "p", type: "string" }],
    createdAt: "",
    updatedAt: "",
  };
  const keys: AutomationStep = {
    kind: "type-keys",
    chunks: [{ data: "sudo -v", delayMs: 0 } as never, { data: "\r", delayMs: 250 }],
    timing: "recorded",
    recorded: true,
  };

  it("a macro becomes an automation that types its keys as recorded", () => {
    expect(importFile({ version: 1, macros: [macro] }).automations).toEqual([
      {
        id: "n1",
        name: "Login",
        description: "logs in",
        tags: ["ops"],
        steps: [keys],
        triggers: [],
        createdAt: "",
        updatedAt: "",
      },
    ]);
  });

  it("a workflow keeps its steps, triggers and parameters", () => {
    const result = importFile({ version: 1, workflows: [workflow] });
    expect(result.automations[0]).toEqual({
      id: "n1",
      name: "Release",
      description: undefined,
      tags: [],
      steps: [
        { kind: "run-automation", automationId: "m1", continueOnError: true },
        {
          kind: "conditional",
          condition: { left: "a", op: "eq", right: "a" },
          then: [{ kind: "loop", loop: { kind: "count", count: 1 }, body: [runs("m1")] }],
        },
      ],
      triggers: [{ kind: "on-connect", connectionIds: ["c"] }],
      parameters: [{ name: "p", type: "string" }],
      triggersEnabled: false,
      createdAt: "",
      updatedAt: "",
    });
    expect(outside(result)).toEqual([{ name: "Release", runs: null }]);
  });

  it("the one file with both lists, and its run steps run the imported copies", () => {
    // Slices 6 to 8 exported a run-automation step as run-macro, whatever it ran.
    const second = {
      ...workflow,
      id: "w2",
      name: "All",
      steps: [{ kind: "run-macro", macroId: "w1" }, keys],
      triggers: [{ kind: "manual" }],
    };
    const result = importFile({ version: 1, macros: [macro], workflows: [workflow, second] });
    const [login, release, all] = result.automations;
    expect(login.steps).toEqual([keys]);
    expect(release.steps[0]).toMatchObject({ kind: "run-automation", automationId: login.id });
    expect(JSON.stringify(release.steps[1])).toContain(`"automationId":"${login.id}"`);
    expect(all.steps).toEqual([runs(release.id), keys]);
    expect(outside(result)).toEqual([]);
  });

  it.each(["legacy", "collision"])("every stored workflow of the %s fixture", (kind) => {
    const { workflows } = JSON.parse(testdata(`workflows_${kind}.json`)) as {
      workflows: unknown[];
    };
    const result = importFile({ version: 1, workflows });
    expect(result.automations).toHaveLength(workflows.length);
  });
});

describe("run steps", () => {
  it("run the imported copy, also when it comes later, nested, or is itself", () => {
    const result = importFile(
      exported(
        automation({ id: "a", steps: [runs("b"), runs("a")] }),
        automation({
          id: "b",
          name: "B",
          steps: [
            {
              kind: "conditional",
              condition: { left: "", op: "eq", right: "" },
              then: [],
              else: [runs("a")],
            },
          ],
        })
      )
    );
    expect(result.automations[0].steps).toEqual([runs("n2"), runs("n1")]);
    expect(JSON.stringify(result.automations[1])).toContain('"automationId":"n1"');
    expect(outside(result)).toEqual([]);
  });

  it("that run one the file does not hold keep their id and are reported", () => {
    const library = [
      automation({ id: "here", name: "Cleanup" }),
      automation({ id: "x", name: "B" }),
    ];
    const result = importInto(
      library,
      exported(automation({ name: "New", steps: [runs("here"), runs("gone"), runs("gone")] }))
    );
    expect(result.automations[0].steps).toEqual([runs("here"), runs("gone"), runs("gone")]);
    expect(outside(result)).toEqual([
      { name: "New", runs: "Cleanup" },
      { name: "New", runs: null },
    ]);
  });

  it("are never matched by name", () => {
    const library = [automation({ id: "other-id", name: "Cleanup" })];
    const result = importInto(
      library,
      exported(automation({ name: "New", steps: [runs("Cleanup")] }))
    );
    expect(outside(result)).toEqual([{ name: "New", runs: null }]);
  });

  it("without a chosen automation are left alone", () => {
    const result = importFile(exported(automation({ steps: [runs("")] })));
    expect(result.automations[0].steps).toEqual([runs("")]);
    expect(outside(result)).toEqual([]);
  });

  it("with an id two entries share run the first", () => {
    const result = importFile(
      exported(
        automation({ name: "1" }),
        automation({ name: "2" }),
        automation({ id: "c", steps: [runs("a")] })
      )
    );
    expect(result.automations[2].steps).toEqual([runs("n1")]);
  });
});

describe("an import is never trusted", () => {
  it.each<[string, Automation["triggers"], string]>([
    ["a connection", [{ kind: "on-connect", connectionIds: ["c"] }], "On connect"],
    ["a hotkey", [{ kind: "hotkey", binding: "F9" }], "Hotkey F9"],
    // In display words, never the stored "Cmd" off macOS (#9776).
    [
      "a hotkey with Cmd",
      [{ kind: "hotkey", binding: "Shift+Alt+Cmd+K" }],
      "Hotkey Shift+Alt+Super+K",
    ],
    ["a disconnect", [{ kind: "on-disconnect", connectionIds: ["c"] }], "On disconnect"],
    [
      "an output match (#6701)",
      [{ kind: "on-output-match", connectionIds: ["c"], pattern: "ok" }],
      "On output match",
    ],
  ])("arrives with its triggers off, named: %s", (_name, triggers, off) => {
    const result = importFile(exported(automation({ triggers, triggersEnabled: true })));
    expect(result.automations[0]).toMatchObject({ triggers, triggersEnabled: false });
    expect(result.entries[0].triggersOff).toEqual([off]);
  });

  it("without a trigger has nothing to switch off", () => {
    const result = importFile(exported(automation({ triggersEnabled: false })));
    expect(result.automations[0]).not.toHaveProperty("triggersEnabled");
    expect(result.entries[0].triggersOff).toEqual([]);
  });

  it("names the ones that run a local program, nested ones too, and keeps the step", () => {
    const step: AutomationStep = { kind: "run-local-process", program: "rm", args: ["-rf"] };
    const nested: AutomationStep = {
      kind: "loop",
      loop: { kind: "count", count: 1 },
      body: [
        {
          kind: "conditional",
          condition: { left: "", op: "eq", right: "" },
          then: [],
          else: [step],
        },
      ],
    };
    const result = importFile(
      exported(automation({ name: "A", steps: [step] }), automation({ name: "B", steps: [nested] }))
    );
    expect(result.entries.map((e) => e.localProcess)).toEqual([true, true]);
    expect(result.automations[1].steps).toEqual([nested]);
  });

  it("drops every script file reference and anything that speaks for it", () => {
    const script = {
      kind: "run-script",
      script: "echo hi",
      sourcePath: "/home/u/.ssh/id_ed25519",
      sourcePathConfirmed: true,
    } as AutomationStep;
    const nested: AutomationStep = {
      kind: "loop",
      loop: { kind: "count", count: 1 },
      body: [script],
    };
    const result = importFile(exported(automation({ steps: [script, nested] })));
    const clean = { kind: "run-script", script: "echo hi" };
    expect(result.automations[0].steps).toEqual([clean, { ...nested, body: [clean] }]);
    expect(result.entries[0].removedScriptPaths).toEqual([
      "/home/u/.ssh/id_ed25519",
      "/home/u/.ssh/id_ed25519",
    ]);
  });

  it("gets fresh ids and free names, and overwrites nothing", () => {
    const library = [automation({ id: "a", name: "Deploy" })];
    const result = importInto(
      library,
      exported(automation({ id: "a" }), automation({ id: "b" }), automation({ id: "c", name: "X" }))
    );
    expect(result.automations.map((a) => [a.id, a.name])).toEqual([
      ["n1", "Deploy (imported)"],
      ["n2", "Deploy (imported 2)"],
      ["n3", "X"],
    ]);
    // The summary says which ones are copies, and of what (files-1).
    expect(result.entries.map((e) => e.renamedFrom)).toEqual(["Deploy", "Deploy", undefined]);
  });

  it("cannot reach an object's prototype", () => {
    const json = `{"version":1,"automations":[{"name":"X","steps":[],"__proto__":{"polluted":1}}]}`;
    const [copy] = importFile(json).automations;
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect((copy as unknown as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("a bad file imports nothing", () => {
  it.each([
    ["malformed JSON", "{", /not valid JSON/],
    ["no list", '{"version":1}', /holds no automations/],
    ["not an object", "[]", /holds no automations/],
    ["a newer version", '{"version":9,"automations":[]}', /newer version of termiHub/],
    ["no version", '{"automations":[]}', /Unsupported automation file version/],
    ["a list that is none", '{"version":1,"automations":{}}', /missing “automations” array/],
    ["an unnamed entry", '{"version":1,"automations":[{"steps":[]}]}', /missing a name/],
    [
      "an unnamed entry of a newer build",
      '{"version":1,"automations":[{"steps":[{"kind":"teleport"}]}]}',
      /missing a name/,
    ],
  ])("%s", (_name, json, message) => {
    expect(() => parseAutomationFile(json)).toThrow(message);
  });

  it.each(["automations", "macros", "workflows"])("when only %s is malformed", (bad) => {
    const file = { version: 1, automations: [], macros: [], workflows: [], [bad]: [{ name: "" }] };
    expect(() => parseAutomationFile(JSON.stringify(file))).toThrow(/Invalid/);
  });
});

describe("a file of a newer build", () => {
  it.each<[string, object, string]>([
    ["the automation", { later: true }, "a setting (“later”)"],
    [
      "a step",
      { steps: [{ kind: "wait", delayMs: 1, later: 1 }] },
      "a setting of step 1 (“later”)",
    ],
    [
      "a chunk",
      { steps: [{ kind: "type-keys", chunks: [{ data: "x", delayMs: 0, later: 1 }] }] },
      "a setting of step 1 (“later”)",
    ],
    [
      "a nested step",
      {
        steps: [
          {
            kind: "loop",
            loop: { kind: "count", count: 1 },
            body: [{ kind: "wait", delayMs: 1, retry: { count: 1, later: 1 } }],
          },
        ],
      },
      "a setting of step 1 (“later”)",
    ],
    [
      "a trigger",
      { triggers: [{ kind: "hotkey", binding: "F8", later: 1 }] },
      "a setting of trigger 1 (“later”)",
    ],
    [
      "a value it asks for",
      { parameters: [{ name: "p", type: "string", later: 1 }] },
      "a setting of value 1 (“later”)",
    ],
  ])("loses an unknown key of %s, and says which", (_where, over, part) => {
    const result = importFile(
      exported(automation({ ...over, name: "New" } as Partial<Automation>))
    );
    expect(leftOut(result)).toEqual([["New", part]]);
    const [{ importedInPart, ...taken }] = result.automations;
    expect(JSON.stringify(taken)).not.toContain("later");
    // Its row says so until it was saved once; a file cannot say so, nor is it exported.
    expect(importedInPart).toEqual([part]);
    expect(exported(result.automations[0])).not.toContain("importedInPart");
  });

  it("says so for old lists too, and only for the entry it is true of", () => {
    const macro = { name: "M", steps: [{ data: "x", delayMs: 0 }] };
    const result = importFile({
      version: 1,
      macros: [macro, { ...macro, name: "N", later: 1 }],
      workflows: [{ name: "W", steps: [{ kind: "wait", delayMs: 1, later: 1 }] }],
    });
    expect(leftOut(result)).toEqual([
      ["N", "a setting (“later”)"],
      ["W", "a setting of step 1 (“later”)"],
    ]);
  });

  it("says nothing about what an import sets itself", () => {
    const result = importFile(
      exported(
        automation({
          triggersEnabled: true,
          parameters: [],
          legacy: { from: "macro", version: 1 },
          importedInPart: ["x"],
        })
      )
    );
    expect(leftOut(result)).toEqual([]);
    expect(result.automations[0]).not.toHaveProperty("legacy");
    expect(result.automations[0]).not.toHaveProperty("importedInPart");
  });

  it.each<[string, object, string]>([
    ["a step", { steps: [{ kind: "teleport", to: "x" }] }, "teleport"],
    [
      "a nested step",
      {
        steps: [
          { kind: "wait", delayMs: 1 },
          {
            kind: "conditional",
            condition: { left: "", op: "eq", right: "" },
            then: [],
            else: [{ kind: "loop", loop: { kind: "count", count: 1 }, body: [{ kind: "zap" }] }],
          },
        ],
      },
      "zap",
    ],
    ["a trigger", { triggers: [{ kind: "on-full-moon" }] }, "on-full-moon"],
  ])(
    "refuses the entry with an unknown kind of %s by name, and takes the rest",
    (_w, over, kind) => {
      const odd = automation({ ...over, id: "odd", name: "Odd" } as Partial<Automation>);
      const result = importFile(
        exported(
          automation({ id: "a" }),
          odd,
          automation({ id: "c", name: "C", steps: [runs("odd")] })
        )
      );
      expect(result.refused).toEqual([{ name: "Odd", kind }]);
      expect(result.automations.map((a) => a.name)).toEqual(["Deploy", "C"]);
      // What runs the refused one is not left to fail unannounced.
      expect(outside(result)).toEqual([{ name: "C", runs: null }]);
    }
  );

  it("with a kind named like something every object has is refused too", () => {
    const odd = automation({ steps: [{ kind: "constructor" }] as never });
    expect(importFile(exported(odd)).refused).toEqual([{ name: "Deploy", kind: "constructor" }]);
  });
});

describe("describeLeftOut (#6178)", () => {
  it("leads with how many settings a newer termiHub wrote, and where", () => {
    expect(describeLeftOut(["a setting (“own”)", "a setting (“imported”)"])).toBe(
      "2 settings from a newer termiHub (“own”, “imported”)"
    );
    expect(describeLeftOut(["a setting of step 2 (“later”)"])).toBe(
      "1 setting from a newer termiHub (“later”) in step 2"
    );
    expect(describeLeftOut(["a setting of step 2 (“a”)", "a setting of trigger 1 (“b”)"])).toBe(
      "2 settings from a newer termiHub (“a”, “b”) in step 2 and trigger 1"
    );
  });

  it("keeps a part it does not recognise as written", () => {
    expect(describeLeftOut(["something odd"])).toBe("something odd");
  });
});

describe("automations that already exist (#6224)", () => {
  const library = [
    automation({ id: "lib", name: "Deploy", createdAt: "2025-01-01T00:00:00Z" }),
    automation({ id: "lib-b", name: "Backup" }),
  ];

  it("names each one once, with the automation of the library it meets", () => {
    const file = exported(
      automation({ id: "a" }),
      automation({ id: "b" }),
      automation({ id: "c", name: "X" })
    );
    expect(importConflicts(parseAutomationFile(file), library)).toEqual([
      { name: "Deploy", existingId: "lib" },
    ]);
    expect(importConflicts(parseAutomationFile(file), [])).toEqual([]);
  });

  it("adds a copy by default, and changes nothing of the library", () => {
    const result = importInto(library, exported(automation({ id: "a" })));
    expect(result.automations.map((a) => [a.id, a.name])).toEqual([["n1", "Deploy (imported)"]]);
    expect(result.skipped).toEqual([]);
    expect(result.entries[0].replaced).toBeUndefined();
  });

  it("skips the ones the user keeps", () => {
    const result = importInto(
      library,
      exported(automation({ id: "a" }), automation({ id: "c", name: "X" })),
      { Deploy: "skip" }
    );
    expect(result.automations.map((a) => a.name)).toEqual(["X"]);
    expect(result.skipped).toEqual(["Deploy"]);
  });

  it("replaces under the library's id and name, with its triggers off", () => {
    const result = importInto(
      library,
      exported(
        automation({
          id: "a",
          steps: [{ kind: "send-command", command: "make release" }],
          triggers: [{ kind: "hotkey", binding: "F9" }],
          triggersEnabled: true,
        })
      ),
      { Deploy: "replace" }
    );
    const [replaced] = result.automations;
    expect([replaced.id, replaced.name]).toEqual(["lib", "Deploy"]);
    expect(replaced.steps).toEqual([{ kind: "send-command", command: "make release" }]);
    expect(replaced.triggersEnabled).toBe(false);
    expect(result.entries[0].replaced).toBe(true);
    expect(result.entries[0].renamedFrom).toBeUndefined();
  });

  it("replaces one automation once: a second of that name is a copy", () => {
    const result = importInto(library, exported(automation({ id: "a" }), automation({ id: "b" })), {
      Deploy: "replace",
    });
    expect(result.automations.map((a) => [a.id, a.name])).toEqual([
      ["lib", "Deploy"],
      ["n2", "Deploy (imported)"],
    ]);
    expect(result.entries.map((e) => e.replaced)).toEqual([true, undefined]);
  });

  it("runs the replaced one, and the library's one in place of a skipped one", () => {
    const file = exported(
      automation({ id: "a" }),
      automation({ id: "b", name: "Backup" }),
      automation({ id: "c", name: "Caller", steps: [runs("a"), runs("b")] })
    );
    const result = importInto(library, file, { Deploy: "replace", Backup: "skip" });
    const caller = result.automations.find((a) => a.name === "Caller")!;
    expect(caller.steps).toEqual([runs("lib"), runs("lib-b")]);
    const entry = result.entries.find((e) => e.automation.name === "Caller")!;
    expect(entry.runsKept).toEqual(["Backup"]);
    expect(entry.outside).toEqual([]);
  });
});

describe("folders (#7987)", () => {
  const folder = (id: string, name: string, parentId: string | null = null): AutomationFolder => ({
    id,
    name,
    parentId,
    isExpanded: false,
  });
  // Deploy / Prod holds "Ship", Deploy / Test is empty, Tools holds "Lint".
  const library = [
    folder("d", "Deploy"),
    folder("p", "Prod", "d"),
    folder("t", "Test", "d"),
    folder("o", "Tools"),
  ];
  const ship = automation({ id: "ship", name: "Ship", folderId: "p" });
  const lint = automation({ id: "lint", name: "Lint", folderId: "o" });
  const top = automation({ id: "top", name: "Top" });

  /** Import `json` into `automations` and `folders`, with folder ids F1, F2, … */
  function importWith(
    json: string,
    folders: AutomationFolder[] = [],
    automations: Automation[] = []
  ) {
    let n = 0;
    let f = 0;
    return prepareAutomationImport(
      parseAutomationFile(json),
      automations,
      () => `n${++n}`,
      {},
      folders,
      () => `F${++f}`
    );
  }
  const where = (result: AutomationImport) =>
    Object.fromEntries(
      result.automations.map((a) => [a.name, folderPath(result.folders, a.folderId ?? null)])
    );

  it("writes each automation's folder as its path, and every folder of the library", () => {
    const file = JSON.parse(
      serializeAutomations([ship, lint, top], { folders: library, allFolders: true })
    );
    expect(file.folders).toEqual([["Deploy"], ["Deploy", "Prod"], ["Deploy", "Test"], ["Tools"]]);
    expect(file.automations.map((a: { folderPath?: string[] }) => a.folderPath)).toEqual([
      ["Deploy", "Prod"],
      ["Tools"],
      undefined,
    ]);
    expect(file.automations[0]).not.toHaveProperty("folderId");
  });

  it("lists no folders for one automation, only its own path", () => {
    const file = JSON.parse(serializeAutomations([ship], { folders: library }));
    expect(file).not.toHaveProperty("folders");
    expect(file.automations[0].folderPath).toEqual(["Deploy", "Prod"]);
  });

  it("imports into an empty library in the same folders, the empty one included", () => {
    const json = serializeAutomations([ship, lint, top], { folders: library, allFolders: true });
    const result = importWith(json);
    expect(where(result)).toEqual({ Ship: "Deploy / Prod", Lint: "Tools", Top: "" });
    expect(folderPaths(result.folders)).toEqual([
      ["Deploy"],
      ["Deploy", "Prod"],
      ["Deploy", "Test"],
      ["Tools"],
    ]);
    expect(result.addedFolders).toHaveLength(4);
    expect(result.addedFolders.every((f) => f.isExpanded)).toBe(true);
    expect(result.entries.map((e) => e.folder)).toEqual(["Deploy / Prod", "Tools", undefined]);
    expect(leftOut(result)).toEqual([]);
  });

  it("uses the folders of the library with those names and adds only the missing ones", () => {
    const json = serializeAutomations([ship, lint], { folders: library, allFolders: true });
    // Here "Deploy" exists, with a "Prod" under another folder of the same name.
    const here = [folder("x", "Deploy"), folder("y", "Other"), folder("z", "Prod", "y")];
    const result = importWith(json, here);
    expect(result.folders.slice(0, 3)).toEqual(here);
    expect(result.addedFolders.map((f) => [f.name, f.parentId])).toEqual([
      ["Prod", "x"],
      ["Test", "x"],
      ["Tools", null],
    ]);
    expect(result.automations.map((a) => a.folderId)).toEqual(["F1", "F3"]);
    expect(where(result)).toEqual({ Ship: "Deploy / Prod", Lint: "Tools" });
  });

  it("adds no folder when all of them exist", () => {
    const json = serializeAutomations([ship], { folders: library, allFolders: true });
    const result = importWith(json, library);
    expect(result.addedFolders).toEqual([]);
    expect(result.automations[0].folderId).toBe("p");
  });

  it("imports an older file without folders at the top level", () => {
    const result = importWith(JSON.stringify({ version: 1, automations: [EVERYTHING] }), library);
    expect(result.automations[0]).not.toHaveProperty("folderId");
    expect(result.addedFolders).toEqual([]);
    expect(result.folders).toEqual(library);
  });

  it("never takes a folder id from a file", () => {
    const json = JSON.stringify({ version: 1, automations: [{ ...EVERYTHING, folderId: "p" }] });
    expect(importWith(json, library).automations[0]).not.toHaveProperty("folderId");
  });

  it("puts an entry with a path it cannot read at the top level, and says so", () => {
    const json = JSON.stringify({
      version: 1,
      folders: [["Fine"], "not a path", [""]],
      automations: [{ ...EVERYTHING, folderPath: ["Deploy", 3] }],
    });
    const result = importWith(json);
    expect(result.automations[0]).not.toHaveProperty("folderId");
    expect(result.entries[0].leftOut).toEqual(["a setting (“folderPath”)"]);
    expect(result.addedFolders.map((f) => f.name)).toEqual(["Fine"]);
  });

  it("keeps a replaced automation in its own folder and creates none for a skipped one", () => {
    const json = serializeAutomations([ship], { folders: library });
    const mine = automation({ id: "mine", name: "Ship", folderId: "o" });
    for (const choice of ["replace", "skip"] as const) {
      let n = 0;
      const result = prepareAutomationImport(
        parseAutomationFile(json),
        [mine],
        () => `n${++n}`,
        { Ship: choice },
        [folder("o", "Tools")],
        () => "F"
      );
      expect(result.addedFolders).toEqual([]);
      expect(result.automations.every((a) => a.folderId === undefined)).toBe(true);
    }
  });
});
