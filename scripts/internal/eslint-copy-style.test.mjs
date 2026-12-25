import { describe, it, expect } from "vitest";
import { RuleTester } from "eslint";
import tseslint from "typescript-eslint";
import {
  britishSpelling,
  glossaryTerm,
  copyStyleRule,
  formatMessage,
  parseMessage,
  straightQuoted,
  straightQuotedExpression,
  titleCaseWords,
} from "./eslint-copy-style.mjs";
import { pruneBaseline, toBaseline } from "./copy-style-baseline.mjs";

describe("titleCaseWords", () => {
  it("flags capitalized words after the first word", () => {
    expect(titleCaseWords("Save & Connect")).toEqual(["Connect"]);
    expect(titleCaseWords("Clear History")).toEqual(["History"]);
    expect(titleCaseWords("Read-Only Mode")).toEqual(["Only", "Mode"]);
  });

  it("allows sentence case, acronyms, mixed-case names and proper nouns", () => {
    expect(titleCaseWords("Allow experimental features")).toEqual([]);
    expect(titleCaseWords("Open SSH session in termiHub")).toEqual([]);
    expect(titleCaseWords("Use PowerShell on Windows or macOS")).toEqual([]);
    expect(titleCaseWords("Press Ctrl and Shift")).toEqual([]);
  });

  it("allows multi-word product names", () => {
    expect(titleCaseWords("Open folder in VS Code")).toEqual([]);
    expect(titleCaseWords("Open in VS Code Now")).toEqual(["Now"]);
  });

  it("restarts at a new sentence and skips quoted names", () => {
    expect(titleCaseWords("Saved. Reconnect to apply")).toEqual([]);
    expect(titleCaseWords("Error: Something failed")).toEqual([]);
    expect(titleCaseWords('Delete "My Server"')).toEqual([]);
  });
});

describe("britishSpelling", () => {
  it("finds British spellings and names the US form", () => {
    expect(britishSpelling("Transfer cancelled")?.us).toBe("canceled / canceling");
    expect(britishSpelling("Pick a colour")?.us).toBe("color");
    expect(britishSpelling("Initialise the store")?.us).toBe("-ize / -ization");
  });

  it("leaves US spelling and look-alikes alone", () => {
    expect(britishSpelling("Transfer canceled")).toBeNull();
    expect(britishSpelling("Pick a color")).toBeNull();
    expect(britishSpelling("Cancellation pending")).toBeNull();
    expect(britishSpelling("Raise the window, otherwise wise")).toBeNull();
  });
});

describe("message format", () => {
  it("round-trips the check and text, including quotes and dashes", () => {
    const text = 'Saved "a" — b';
    expect(parseMessage(formatMessage("sentence-case", text))).toEqual({
      check: "sentence-case",
      text,
    });
    expect(parseMessage("some other message")).toBeNull();
  });
});

describe("baseline tool", () => {
  it("counts violations per file, check and text", () => {
    expect(
      toBaseline([
        { file: "b.tsx", check: "discard", text: "Just close" },
        { file: "a.tsx", check: "sentence-case", text: "Save Now" },
        { file: "a.tsx", check: "sentence-case", text: "Save Now" },
      ])
    ).toEqual({
      "a.tsx": { "sentence-case": { "Save Now": 2 } },
      "b.tsx": { discard: { "Just close": 1 } },
    });
  });

  it("prunes fixed entries and never adds new ones", () => {
    const baseline = {
      "a.tsx": { "sentence-case": { "Save Now": 2, "Clear History": 1 } },
      "b.tsx": { discard: { "Just close": 1 } },
    };
    const current = {
      "a.tsx": { "sentence-case": { "Save Now": 1, "New Thing": 1 } },
      "b.tsx": { discard: { "Just close": 1 } },
    };
    const { pruned, stale } = pruneBaseline(baseline, current);
    expect(pruned).toEqual({
      "a.tsx": { "sentence-case": { "Save Now": 1 } },
      "b.tsx": { discard: { "Just close": 1 } },
    });
    expect(stale).toEqual([
      { file: "a.tsx", check: "sentence-case", text: "Save Now", count: 1 },
      { file: "a.tsx", check: "sentence-case", text: "Clear History", count: 1 },
    ]);
  });
});

describe("copy/copy-style on menu items (#5491)", () => {
  RuleTester.describe = describe;
  RuleTester.it = it;
  const tester = new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  });
  const options = [{ baselinePath: null }];
  const sentenceCase = (text) => ({ message: formatMessage("sentence-case", text) });

  tester.run("copy-style", copyStyleRule, {
    valid: [
      { code: "<MenuItem><Icon /> Save to file</MenuItem>", options },
      { code: "<MenuItem>Open SSH session in termiHub</MenuItem>", options },
      { code: "<MenuItem>Open SFTP browser</MenuItem>", options },
      { code: "<MenuItem>Open in VS Code</MenuItem>", options },
      { code: '<MenuItem>{pinned ? "Unpin" : "Pin to top"}</MenuItem>', options },
      { code: "<ContextMenu.Item>Copy all</ContextMenu.Item>", options },
      // Text inside a nested component (a hint, a shortcut) is not the label.
      { code: "<MenuItem>Copy<Kbd>Ctrl Shift C</Kbd></MenuItem>", options },
      // Not a menu row: plain elements are only spell-checked.
      { code: "<div>Save to File</div>", options },
    ],
    invalid: [
      {
        code: "<MenuItem><Icon /> Save to File</MenuItem>",
        options,
        errors: [sentenceCase("Save to File")],
      },
      {
        code: "<MenuCheckboxItem>Horizontal Scrolling</MenuCheckboxItem>",
        options,
        errors: [sentenceCase("Horizontal Scrolling")],
      },
      {
        code: "<MenuSubTrigger>Move to Window</MenuSubTrigger>",
        options,
        errors: [sentenceCase("Move to Window")],
      },
      {
        code: "<RadixDropdownMenu.Item>Copy All</RadixDropdownMenu.Item>",
        options,
        errors: [sentenceCase("Copy All")],
      },
      {
        code: '<MenuItem>{pinned ? "Unpin" : "Pin to Top"}</MenuItem>',
        options,
        errors: [sentenceCase("Pin to Top")],
      },
      {
        code: "<MenuItem><span>Close Tab</span></MenuItem>",
        options,
        errors: [sentenceCase("Close Tab")],
      },
      {
        code: 'const items = [{ id: "clear", label: "Clear Terminal" }];',
        options,
        errors: [sentenceCase("Clear Terminal")],
      },
    ],
  });
});

describe("copy/copy-style on accessible names, tooltips and titles (#5493)", () => {
  RuleTester.describe = describe;
  RuleTester.it = it;
  const tester = new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  });
  const options = [{ baselinePath: null }];
  const sentenceCase = (text) => ({ message: formatMessage("sentence-case", text) });

  tester.run("copy-style", copyStyleRule, {
    valid: [
      { code: '<button aria-label="Split terminal right" />', options },
      { code: '<Tooltip content="Match whole word"><b /></Tooltip>', options },
      { code: '<span title="Open SSH session in termiHub" />', options },
      { code: '<span title="Back to commands (Backspace)" />', options },
      { code: '<input aria-label="Require authentication (HTTP Basic Auth)" />', options },
      // A control the text refers to is quoted, like a user's name.
      { code: '<p title="Enter a URL and click “Start”." />', options },
      { code: 'const e = { title: "Authentication failed", message: "Bad Key" };', options },
      // `content` is only tooltip text on a Tooltip.
      { code: '<meta content="Not Copy At All" />', options },
    ],
    invalid: [
      {
        code: '<button aria-label="Split Terminal Right" />',
        options,
        errors: [sentenceCase("Split Terminal Right")],
      },
      {
        code: '<button aria-label={on ? "Stop Broadcast" : "Broadcast input"} />',
        options,
        errors: [sentenceCase("Stop Broadcast")],
      },
      {
        code: '<Tooltip content="Match Case"><b /></Tooltip>',
        options,
        errors: [sentenceCase("Match Case")],
      },
      {
        code: '<span title="Go Up" />',
        options,
        errors: [sentenceCase("Go Up")],
      },
      {
        code: '<Modal title="Unsaved Changes" />',
        options,
        errors: [sentenceCase("Unsaved Changes")],
      },
      {
        code: 'const e = { title: "Could Not Reach Host", message: "x" };',
        options,
        errors: [sentenceCase("Could Not Reach Host")],
      },
    ],
  });
});

describe("glossaryTerm (#6159)", () => {
  it("names the glossary term for an old name", () => {
    expect(glossaryTerm("Port forwarding")?.term).toBe("tunnel");
    expect(glossaryTerm("Add a port forward")?.term).toBe("tunnel");
    expect(glossaryTerm("Stop persistent session?")?.term).toBe("background session");
    expect(glossaryTerm("Connection lost")?.term).toBe('"Reconnecting…" or "Session ended"');
    expect(glossaryTerm("Connection lost — reconnecting…")?.term).toBe(
      '"Reconnecting…" or "Session ended"'
    );
    expect(glossaryTerm("Disconnected")?.term).toBe('"Session ended" or "Connection failed"');
    expect(glossaryTerm("Taken over by another desktop")?.term).toBe('"another termiHub"');
    expect(glossaryTerm("Re-deploy agent")?.term).toBe('"Update agent"');
    expect(glossaryTerm("Redeploy")?.term).toBe('"Update agent"');
    expect(glossaryTerm("Unlock credential store")?.term).toBe('"saved passwords"');
    expect(glossaryTerm("Credential storage")?.term).toBe('"saved passwords"');
    expect(glossaryTerm("your master-password vault")?.term).toBe('"saved passwords"');
  });

  it("leaves the glossary's own words and other uses alone", () => {
    expect(glossaryTerm("New tunnel")).toBeNull();
    expect(glossaryTerm("X11 forwarding by default")).toBeNull();
    expect(glossaryTerm("Device disconnected — reconnecting…")).toBeNull();
    expect(glossaryTerm("The connection was lost.")).toBeNull();
    expect(glossaryTerm("Stop background session?")).toBeNull();
    expect(glossaryTerm("Taken over by another termiHub")).toBeNull();
    expect(glossaryTerm("Deploy agent")).toBeNull();
    expect(glossaryTerm("Unlock saved passwords")).toBeNull();
    expect(glossaryTerm("Windows Credential Manager")).toBeNull();
  });
});

describe("copy/copy-style glossary check (#6159)", () => {
  RuleTester.describe = describe;
  RuleTester.it = it;
  const tester = new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  });
  const options = [{ baselinePath: null }];
  const glossary = (text) => ({ message: formatMessage("glossary", text) });

  tester.run("copy-style", copyStyleRule, {
    valid: [
      { code: '<span title="New tunnel" />', options },
      { code: "<p>The connection was lost.</p>", options },
      { code: 'const words = ["Port forwarding"];', options },
    ],
    invalid: [
      {
        code: '<span title="Port forwarding" />',
        options,
        errors: [glossary("Port forwarding")],
      },
      {
        code: "<p>Disconnected</p>",
        options,
        errors: [glossary("Disconnected")],
      },
      {
        code: 'const e = { title: "Connection lost" };',
        options,
        errors: [glossary("Connection lost")],
      },
    ],
  });
});

describe("straightQuoted (#8457)", () => {
  it("finds straight double quotes and single-quoted names", () => {
    expect(straightQuoted('Delete "My Server"?')).toBe('"My Server"');
    expect(straightQuoted("Plugin 'acme' is not installed")).toBe("'acme'");
    expect(straightQuoted("Install plugin '{…}'…")).toBe("'{…}'");
  });

  it("allows apostrophes and curly quotes", () => {
    expect(straightQuoted("Couldn't change permissions for “passwd”")).toBeNull();
    expect(straightQuoted("The agent's users' files")).toBeNull();
    expect(straightQuoted("Can't open it, don't retry")).toBeNull();
  });
});

describe("straightQuotedExpression (#8457)", () => {
  it("flags a straight-quoted interpolation", () => {
    expect(straightQuotedExpression('"{…}" already exists in {…}.')).toBe(true);
    expect(straightQuotedExpression("Plugin '{…}' is disabled")).toBe(true);
  });

  it("ignores attribute selectors, apostrophes and unquoted text", () => {
    expect(straightQuotedExpression('[data-testid="{…}"]')).toBe(false);
    expect(straightQuotedExpression("{…}'s background")).toBe(false);
    expect(straightQuotedExpression('Run "make" in {…}')).toBe(false);
  });
});

describe("copy/copy-style curly-quotes check (#8457)", () => {
  RuleTester.describe = describe;
  RuleTester.it = it;
  const tester = new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  });
  const options = [{ baselinePath: null }];
  const curly = (text) => ({ message: formatMessage("curly-quotes", text) });

  tester.run("copy-style", copyStyleRule, {
    valid: [
      { code: "const m = `${quoteName(name)} already exists in ${dir}.`;", options },
      { code: "<p>Couldn't save “{name}”</p>", options },
      { code: '<span title="Click “Refresh” to list ports" />', options },
      // Logs, selectors and tagged templates are code, not copy.
      { code: 'frontendLog("x", `Plugin "${id}" failed`);', options },
      { code: 'console.warn(`rule "${id}" skipped`);', options },
      { code: 'document.querySelector(`[data-testid="${id}"]`);', options },
      { code: 'const q = css`font-family: "${face}"`;', options },
      // A template without a quoted interpolation, and a plain string outside copy.
      { code: "const m = `${name}'s files`;", options },
      { code: "const shell = 'cd \"/tmp\"';", options },
    ],
    invalid: [
      {
        code: 'const m = `"${name}" already exists in ${dir}.`;',
        options,
        errors: [curly('"{…}" already exists in {…}.')],
      },
      {
        code: "const m = `Plugin '${id}' is not installed`;",
        options,
        errors: [curly("Plugin '{…}' is not installed")],
      },
      {
        code: 'toast.success(`Saved "${name}" from VS Code`);',
        options,
        errors: [curly('Saved "{…}" from VS Code')],
      },
      {
        code: "<p>&quot;{title}&quot; moves</p>",
        options,
        errors: [curly('"'), curly('" moves')],
      },
      {
        code: '<p>Plugins install as "Verified".</p>',
        options,
        errors: [curly('Plugins install as "Verified".')],
      },
      {
        code: '<button aria-label={`Remove grammar "${name}"`} />',
        options,
        errors: [curly('Remove grammar "{…}"')],
      },
    ],
  });
});

describe("copy/copy-style quoted-name check (#8558)", () => {
  RuleTester.describe = describe;
  RuleTester.it = it;
  const tester = new RuleTester({
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
  });
  const options = [{ baselinePath: null }];
  const quoted = (text) => ({ message: formatMessage("quoted-name", text) });

  tester.run("copy-style", copyStyleRule, {
    valid: [
      {
        code: "toast.failure({ title: `Couldn't connect to ${quoteName(agent.name)}` });",
        options,
      },
      {
        code: "toast.failure({ title: connectFailureTitle(connection.name), reason: err });",
        options,
      },
      { code: "toast.error(`Couldn't stop reconnecting to ${quoteName(agentName)}`);", options },
      { code: "toast.failure({ title: `Couldn't save “${name}”` });", options },
      // Counts and other values are not names; success toasts are out of scope.
      { code: "toast.failure({ title: `Couldn't close ${count} tabs` });", options },
      { code: "toast.success(`${agentName} reconnected`);", options },
      {
        code: "toast.failure({ title: 'Couldn\\'t connect', reason: `${name} refused` });",
        options,
      },
    ],
    invalid: [
      {
        code: "toast.failure({ title: `Couldn't connect to ${agent.name}`, reason: err });",
        options,
        errors: [quoted("Couldn't connect to {…}")],
      },
      {
        code: "toast.error(`Couldn't reconnect to ${agentDisplayName(id)}.`, { id });",
        options,
        errors: [quoted("Couldn't reconnect to {…}.")],
      },
      {
        code: "toast.failure({ title: agent ? `Couldn't delete agent ${agentName}` : 'No agent' });",
        options,
        errors: [quoted("Couldn't delete agent {…}")],
      },
    ],
  });

  it("flags single curly quotes around an interpolation as curly-quotes", () => {
    expect(straightQuotedExpression("The panel with ‘{…}’ crashed")).toBe(true);
    expect(straightQuotedExpression("The panel with “{…}” crashed")).toBe(false);
  });
});
