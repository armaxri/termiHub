import { describe, expect, it, vi } from "vitest";
import {
  isPasswordPrompt,
  isSecretPrompt,
  screenPromptReader,
  textBeforeCursor,
} from "./passwordPrompt";

describe("isPasswordPrompt", () => {
  it.each([
    "Password:",
    "Password: ",
    "[sudo] password for arne: ",
    "arne@db-1's password: ",
    "Enter passphrase for key '/home/arne/.ssh/id_ed25519': ",
    "Enter PIN for 'YubiKey': ",
    "Verification code: ",
    "[sudo] Passwort für arne: ",
    "Contraseña: ",
    "Password for admin@example.com：",
  ])("%j is one", (text) => expect(isPasswordPrompt(text)).toBe(true));

  it.each([
    "",
    "arne@web:~$ ",
    "arne@web:~$ passwd",
    "Opinion: ",
    "login: ",
    "Password: hunter2",
    "The password was changed. Press Enter",
  ])("%j is not", (text) => expect(isPasswordPrompt(text)).toBe(false));
});

describe("textBeforeCursor", () => {
  const buffer = (rows: Array<[string, boolean]>, cursorX: number, cursorY: number) => ({
    baseY: 0,
    cursorX,
    cursorY,
    getLine: (y: number) =>
      rows[y] && {
        isWrapped: rows[y][1],
        translateToString: (_trim?: boolean, start = 0, end = rows[y][0].length) =>
          rows[y][0].slice(start, end),
      },
  });

  it("reads the row up to the cursor", () => {
    expect(textBeforeCursor(buffer([["Password: tail", false]], 10, 0))).toBe("Password: ");
  });

  it("joins the rows a prompt wraps over", () => {
    const rows: Array<[string, boolean]> = [
      ["other", false],
      ["Enter passphrase for ", false],
      ["key: ", true],
    ];
    expect(textBeforeCursor(buffer(rows, 5, 2))).toBe("Enter passphrase for key: ");
  });
});

describe("isSecretPrompt (#6014)", () => {
  it("is a prompt with echo off, whatever its words, or one whose words say so", () => {
    expect(isSecretPrompt("Enter code: ", true)).toBe(true);
    expect(isSecretPrompt("Enter code: ", false)).toBe(false);
    expect(isSecretPrompt("Enter code: ", null)).toBe(false);
    expect(isSecretPrompt("Enter code: ")).toBe(false);
    // A program that shows its own stars reads in raw mode: the words still count.
    expect(isSecretPrompt("Password: ", false)).toBe(true);
    expect(isSecretPrompt("Password: ", null)).toBe(true);
  });
});

describe("screenPromptReader", () => {
  it("answers in the order it was asked, whatever order the echo checks come back in (#9048)", async () => {
    let screen = "$ ";
    const lookups: ((hidden: boolean | null) => void)[] = [];
    const read = screenPromptReader(
      (then) => then(),
      () => screen,
      () => new Promise((resolve) => lookups.push(resolve))
    );
    const answers: [string | null, boolean | null | undefined][] = [];
    for (const key of ["d", "a"]) {
      read((before, hidden) => answers.push([before, hidden]));
      screen += key;
    }
    lookups[1](false);
    lookups[0](null);
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    expect(answers).toEqual([
      ["$ ", null],
      ["$ d", false],
    ]);
  });

  it("answers with no echo flag when the check fails or throws", async () => {
    const answers: (boolean | null | undefined)[] = [];
    screenPromptReader(
      (then) => then(),
      () => "$ ",
      () => Promise.reject(new Error("gone"))
    )((_, hidden) => answers.push(hidden));
    screenPromptReader(
      (then) => then(),
      () => "$ ",
      () => {
        throw new Error("no session");
      }
    )((_, hidden) => answers.push(hidden));
    await vi.waitFor(() => expect(answers).toEqual([null, null]));
  });

  it("says nothing until the screen has what arrived", () => {
    let shown = () => {};
    const then = vi.fn();
    screenPromptReader(
      (next) => void (shown = next),
      () => "$ ",
      () => Promise.resolve(false)
    )(then);
    expect(then).not.toHaveBeenCalled();
    shown();
    return vi.waitFor(() => expect(then).toHaveBeenCalledWith("$ ", false));
  });
});
