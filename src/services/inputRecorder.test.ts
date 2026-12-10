import { afterEach, describe, expect, it, vi } from "vitest";
import {
  InputRecorder,
  PROMPT_READ_LIMIT_MS,
  recordedParts,
  STOP_READ_LIMIT_MS,
  withoutSecrets,
} from "./inputRecorder";
import type { PromptReader } from "./passwordPrompt";

/** A recorder on a clock and a screen the test sets. */
function setup() {
  const at = { time: 0, screen: "$ " };
  const recorder = new InputRecorder(() => at.time);
  /** Type a chunk `after` ms later; `echo` is what it puts on the screen. */
  const type = (data: string, after = 0, echo: string | null = data) => {
    at.time += after;
    recorder.push(data, (then) => then(at.screen));
    if (echo !== null) at.screen += echo;
  };
  return { at, recorder, type };
}

describe("InputRecorder", () => {
  it("keeps every byte, with the time between chunks", () => {
    const { recorder, type } = setup();
    for (const [data, after] of [
      ["l", 5],
      ["\x1b[A", 120.4],
      ["\x03", 0],
      ["grüße 🚀", 10],
      ["\x1b[200~two\r\nlines\x1b[201~", 7000],
      ["\x00\x7f", 1],
    ] as const) {
      type(data, after);
    }
    expect(recorder.finish()).toEqual({
      chunks: [
        { data: "l", delayMs: 0 },
        { data: "\x1b[A", delayMs: 120 },
        { data: "\x03", delayMs: 0 },
        { data: "grüße 🚀", delayMs: 10 },
        { data: "\x1b[200~two\r\nlines\x1b[201~", delayMs: 7000 },
        { data: "\x00\x7f", delayMs: 1 },
      ],
      secrets: [],
      durationMs: 7131,
    });
    expect(recorder.keys).toBe(6);
  });

  it("keeps a paste's place while its text is being read", () => {
    const { at, recorder, type } = setup();
    type("a");
    at.time = 100;
    const paste = recorder.reserve();
    type("b", 50);
    paste.fill("PASTED");
    paste.fill("again");
    expect(recorder.finish().chunks).toEqual([
      { data: "a", delayMs: 0 },
      { data: "PASTED", delayMs: 100 },
      { data: "b", delayMs: 50 },
    ]);
  });

  it("leaves out a paste that was given up or is still pending", () => {
    const { recorder, type } = setup();
    recorder.reserve().cancel();
    recorder.reserve();
    type("a", 5);
    expect(recorder.keys).toBe(1);
    expect(recorder.finish().chunks).toEqual([{ data: "a", delayMs: 0 }]);
  });
});

describe("what is typed at a password prompt", () => {
  afterEach(() => void vi.useRealTimers());

  const sudo = (type: ReturnType<typeof setup>["type"], at: { screen: string }) => {
    type("sudo -v\r", 0, null);
    at.screen = "[sudo] password for arne: ";
    for (const key of "hunter2") type(key, 100, null);
    type("\r", 100, null);
    at.screen = "$ ";
    type("ls\r", 200);
  };

  it("is flagged with its Enter, and named by its prompt", () => {
    const { at, recorder, type } = setup();
    sudo(type, at);
    const { secrets, chunks } = recorder.finish();
    expect(secrets).toEqual([{ start: 1, end: 9, prompt: "[sudo] password for arne:" }]);
    expect(
      chunks
        .slice(1, 9)
        .map((c) => c.data)
        .join("")
    ).toBe("hunter2\r");
  });

  it("is left out, and the place is known", () => {
    const { at, recorder, type } = setup();
    sudo(type, at);
    const recorded = recorder.finish();
    expect(recordedParts(recorded)).toEqual([
      { kind: "keys", chunks: [{ data: "sudo -v\r", delayMs: 0 }] },
      { kind: "left-out" },
      { kind: "keys", chunks: [{ data: "ls\r", delayMs: 0 }] },
    ]);
    expect(withoutSecrets(recorded).map((c) => c.data)).toEqual(["sudo -v\r", "ls\r"]);
  });

  it("is kept apart while something waits for it, whatever the screen shows (#6025)", () => {
    const { at, recorder } = setup();
    at.screen = "Deploy hunter2";
    const read: PromptReader = (then) => then(at.screen);
    recorder.push("hunter2", read, "Deploy");
    recorder.reserve(read, "Deploy").fill("pasted");
    // The wait is over without an Enter: what follows is not part of it.
    at.screen = "$ ";
    recorder.push("x", read);
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 2, prompt: "Deploy" }]);
  });

  it("is flagged when the local PTY reads with echo off, whatever its words (#6014)", () => {
    const recorder = new InputRecorder(() => 0);
    // `stty -echo; printf 'Enter code: '; read x`: no word says password.
    const hidden: PromptReader = (then) => then("Enter code: ", true);
    for (const key of "s3cret\r") recorder.push(key, hidden);
    recorder.push("ls\r", (then) => then("$ ", false));
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 7, prompt: "Enter code:" }]);
  });

  it("still goes by the words where the PTY cannot tell (#6014)", () => {
    const recorder = new InputRecorder(() => 0);
    recorder.push("x", (then) => then("Enter code: ", null));
    recorder.push("p", (then) => then("Password: ", null));
    expect(recorder.finish().secrets).toEqual([{ start: 1, end: 2, prompt: "Password:" }]);
  });

  it("is flagged when the prompt masks it", () => {
    const { at, recorder, type } = setup();
    at.screen = "PIN: ";
    for (const key of "12\r") type(key, 10, key === "\r" ? null : "*");
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 3, prompt: "PIN:" }]);
  });

  it("is flagged when it is pasted", () => {
    const { at, recorder, type } = setup();
    at.screen = "Password: ";
    const paste = recorder.reserve((then) => then(at.screen));
    paste.fill("hunter2");
    type("\r", 10, null);
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 2, prompt: "Password:" }]);
  });

  it("is flagged per prompt, and ends at Ctrl+C", () => {
    const { at, recorder, type } = setup();
    at.screen = "Password: ";
    type("a", 0, null);
    type("\x03", 0, null);
    expect(recorder.atPrompt).toBe(false);
    at.screen = "Password: ";
    type("b", 0, null);
    expect(recorder.atPrompt).toBe(true);
    type("\r", 0, null);
    expect(recorder.finish().secrets.map(({ start, end }) => [start, end])).toEqual([
      [0, 2],
      [2, 4],
    ]);
  });

  it("is not flagged when it is echoed: that was no password prompt", () => {
    const { at, recorder, type } = setup();
    at.screen = "$ grep password: ";
    for (const key of "file\r") type(key, 10);
    expect(recorder.finish().secrets).toEqual([]);
    expect(recorder.atPrompt).toBe(false);
  });

  it("is unflagged at the end when one key only was echoed", () => {
    const { at, recorder, type } = setup();
    at.screen = "$ echo Password: ";
    type("x", 10);
    expect(recorder.finish().secrets).toEqual([]);
  });

  it("stays hidden when other output moves the prompt while it is answered", () => {
    const recorder = new InputRecorder(() => 0);
    recorder.push("p", (then) => then("Password: "));
    recorder.push("w", (then) => then("[1]+  Done   sleep 1"));
    recorder.push("\r", (then) => then(""));
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 3, prompt: "Password:" }]);
  });

  it("never gets in the way of typing when the screen cannot be read", () => {
    const recorder = new InputRecorder(() => 0);
    const broken = () => {
      throw new Error("disposed");
    };
    recorder.push("a", broken);
    recorder.push("b", broken);
    const recorded = recorder.finish();
    expect(recorded.chunks.map((c) => c.data)).toEqual(["a", "b"]);
    // Not known whether it was a password: kept apart (#6070).
    expect(recorded.secrets).toEqual([{ start: 0, end: 2, prompt: "" }]);
  });

  it("judges each chunk by its own screen, in the order it was typed (#6070)", () => {
    const answers: ((before: string) => void)[] = [];
    const judged = vi.fn();
    const recorder = new InputRecorder(() => 0, judged);
    for (const data of ["sudo\r", "pw\r", "ls\r"])
      recorder.push(data, (then) => answers.push(then));
    answers[0]("$ ");
    answers[1]("Password: ");
    answers[2]("$ ");
    expect(judged).toHaveBeenCalledTimes(3);
    expect(recorder.finish().secrets).toEqual([{ start: 1, end: 2, prompt: "Password:" }]);
  });

  it.each([
    ["a later one is answered", 0],
    ["it takes too long", PROMPT_READ_LIMIT_MS],
  ])("keeps only the chunk apart whose answer is lost, once %s (#6070)", (_, passes) => {
    vi.useFakeTimers();
    const answers: ((before: string) => void)[] = [];
    const recorder = new InputRecorder(() => 0);
    recorder.push("a", (then) => then("$ "));
    recorder.push("?", () => {});
    vi.advanceTimersByTime(passes);
    recorder.push("b", (then) => answers.push(then));
    answers[0]("$ a");
    recorder.push("c", (then) => then("$ ab"));
    expect(recorder.finish().secrets).toEqual([{ start: 1, end: 2, prompt: "" }]);
  });

  it("says that a password is typed although an answer before it was lost (#6070)", () => {
    vi.useFakeTimers();
    const recorder = new InputRecorder(() => 0);
    recorder.push("?", () => {});
    recorder.push("p", (then) => then("Password: "));
    expect(recorder.atPrompt).toBe(true);
    recorder.push("\r", (then) => then("Password: "));

    recorder.push("?", () => {});
    recorder.push("x", (then) => then("$ "), "Deploy");
    // Nothing was read for that one, so it says nothing about the one before.
    expect(recorder.atPrompt).toBe(false);
    vi.advanceTimersByTime(PROMPT_READ_LIMIT_MS);
    expect(recorder.atPrompt).toBe(true);
    recorder.dispose();
  });

  it("keeps a lost chunk in the password it belongs to as one place (#6070)", () => {
    const recorder = new InputRecorder(() => 0);
    recorder.push("p", (then) => then("Password: "));
    recorder.push("w", (then) => then(null));
    recorder.push("\r", (then) => then("Password: "));
    recorder.push("l", (then) => then("$ "));
    const recorded = recorder.finish();
    expect(recorded.secrets).toEqual([
      { start: 0, end: 1, prompt: "Password:" },
      { start: 1, end: 2, prompt: "" },
      { start: 2, end: 3, prompt: "Password:" },
    ]);
    expect(recordedParts(recorded).map((part) => part.kind)).toEqual(["left-out", "keys"]);
  });

  it("keeps a lost chunk apart when the prompt around it was none (#6077)", () => {
    const recorder = new InputRecorder(() => 0);
    recorder.push("h", (then) => then("Password hint: "));
    recorder.push("?", (then) => then(null));
    // Echoed: it was no password, but what was not seen stays apart.
    recorder.push("i", (then) => then("Password hint: h?"));
    expect(recorder.finish().secrets).toEqual([{ start: 1, end: 2, prompt: "" }]);
  });

  it("keeps nothing in memory once it is finished or dropped (#6070)", () => {
    vi.useFakeTimers();
    for (const end of ["finish", "dispose"] as const) {
      const recorder = new InputRecorder(() => 0);
      let late = (_: string) => {};
      const slot = recorder.reserve((then) => then("$ "));
      recorder.push("hunter2", (then) => ((late = then), undefined));
      recorder[end]();
      slot.fill("pasted secret");
      late("$ ");
      expect(JSON.stringify(recorder)).not.toMatch(/hunter2|pasted/);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends an answer with the Enter of a paste that was read meanwhile (#6070)", () => {
    const answers: ((before: string) => void)[] = [];
    const recorder = new InputRecorder(() => 0);
    const paste = recorder.reserve((then) => answers.push(then));
    recorder.push("l", (then) => answers.push(then));
    paste.fill("pw\r");
    answers[0]("Password: ");
    answers[1]("$ ");
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 1, prompt: "Password:" }]);
  });

  it("is one answer when a paste ends it before it is judged (#6070)", () => {
    const answers: ((before: string) => void)[] = [];
    const recorder = new InputRecorder(() => 0);
    recorder.push("p", (then) => then("Password: "));
    const paste = recorder.reserve((then) => answers.push(then));
    paste.fill("w\r");
    answers[0]("Password: ");
    expect(recorder.finish().secrets).toEqual([{ start: 0, end: 2, prompt: "Password:" }]);
  });

  it("is not dropped as an echo by an answer that comes after Stop (#6070)", () => {
    let late = (_: string) => {};
    const recorder = new InputRecorder(() => 0);
    recorder.push("p", (then) => then("Password: "));
    recorder.push("w", (then) => ((late = then), undefined));
    const recorded = recorder.finish();
    late("Password: pw");
    expect(recorded.secrets).toEqual([
      { start: 0, end: 1, prompt: "Password:" },
      { start: 1, end: 2, prompt: "" },
    ]);
  });

  it("is not looked for without a screen to read", () => {
    const recorder = new InputRecorder(() => 0);
    recorder.push("a");
    expect(recorder.finish().secrets).toEqual([]);
  });
});

describe("settling before Stop (#7263)", () => {
  afterEach(() => void vi.useRealTimers());

  it("waits for a read that answers within the bound", () => {
    vi.useFakeTimers();
    let answer = (_: string) => {};
    const recorder = new InputRecorder(() => 0);
    recorder.push("true", (then) => then("$ "));
    recorder.push("\r", (then) => ((answer = then), undefined));
    const settled = vi.fn();
    recorder.settle(STOP_READ_LIMIT_MS, settled);
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS / 2);
    answer("$ true");
    expect(settled).toHaveBeenCalledTimes(1);
    const recorded = recorder.finish();
    expect(recorded.secrets).toEqual([]);
    expect(recordedParts(recorded)).toEqual([
      {
        kind: "keys",
        chunks: [
          { data: "true", delayMs: 0 },
          { data: "\r", delayMs: 0 },
        ],
      },
    ]);
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a key apart whose read never answers", () => {
    vi.useFakeTimers();
    const recorder = new InputRecorder(() => 0);
    recorder.push("true", (then) => then("$ "));
    recorder.push("\r", () => {});
    const settled = vi.fn();
    recorder.settle(STOP_READ_LIMIT_MS, settled);
    vi.advanceTimersByTime(STOP_READ_LIMIT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(recorder.finish().secrets).toEqual([{ start: 1, end: 2, prompt: "" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("settles at once with nothing pending", () => {
    vi.useFakeTimers();
    const recorder = new InputRecorder(() => 0);
    recorder.push("ls\r", (then) => then("$ "));
    const settled = vi.fn();
    recorder.settle(STOP_READ_LIMIT_MS, settled);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls nothing once canceled or dropped", () => {
    vi.useFakeTimers();
    for (const end of ["cancel", "dispose"] as const) {
      let answer = (_: string) => {};
      const recorder = new InputRecorder(() => 0);
      recorder.push("\r", (then) => ((answer = then), undefined));
      const settled = vi.fn();
      const cancel = recorder.settle(STOP_READ_LIMIT_MS, settled);
      if (end === "cancel") cancel();
      else recorder.dispose();
      answer("$ ");
      vi.advanceTimersByTime(PROMPT_READ_LIMIT_MS);
      expect(settled).not.toHaveBeenCalled();
      recorder.dispose();
    }
  });
});
