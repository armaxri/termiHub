import { describe, expect, it, vi } from "vitest";
import {
  fanOutBroadcastInput,
  looksLikeTerminalReply,
  type BroadcastTarget,
} from "./broadcastInput";

// The source tab is part of its own target set (#1955).
const TARGETS: BroadcastTarget[] = [
  { tabId: "src-tab", sessionId: "src-session" },
  { tabId: "a-tab", sessionId: "a-session" },
  { tabId: "b-tab", sessionId: "b-session" },
  { tabId: "dead-tab", sessionId: null },
];

function fanOut(data: string, fromUser: boolean, targets = TARGETS) {
  const send = vi.fn();
  const echo = vi.fn();
  fanOutBroadcastInput(data, fromUser, "src-session", targets, { send, echo });
  return {
    sentTo: send.mock.calls.map(([sessionId, sent]) => [sessionId, sent]),
    echoedTo: echo.mock.calls.map(([tabId]) => tabId),
  };
}

describe("fanOutBroadcastInput (#7760)", () => {
  it("does not broadcast a cursor position report from the source", () => {
    const { sentTo, echoedTo } = fanOut("\x1b[12;1R", false);
    expect(sentTo).toEqual([["src-session", "\x1b[12;1R"]]);
    expect(echoedTo).toEqual([]);
  });

  it("does not broadcast a device attributes reply from the source", () => {
    const { sentTo } = fanOut("\x1b[?62;22c", false);
    expect(sentTo).toEqual([["src-session", "\x1b[?62;22c"]]);
  });

  it("does not broadcast a focus report from the source", () => {
    expect(fanOut("\x1b[I", false).sentTo).toEqual([["src-session", "\x1b[I"]]);
    expect(fanOut("\x1b[O", false).sentTo).toEqual([["src-session", "\x1b[O"]]);
  });

  it("still sends the source its own reply when the source is not a target", () => {
    const others = TARGETS.filter((t) => t.tabId !== "src-tab");
    expect(fanOut("\x1b[12;1R", false, others).sentTo).toEqual([["src-session", "\x1b[12;1R"]]);
  });

  it("broadcasts typed keys to every connected target and echoes them", () => {
    const { sentTo, echoedTo } = fanOut("ls\r", true);
    expect(sentTo).toEqual([
      ["src-session", "ls\r"],
      ["a-session", "ls\r"],
      ["b-session", "ls\r"],
    ]);
    expect(echoedTo).toEqual(["src-tab", "a-tab", "b-tab"]);
  });

  it("broadcasts a typed key that looks like a reply when xterm says it is the user's", () => {
    // Shift+F3 is `CSI 1 ; 2 R`, the same shape as a cursor position report.
    const { sentTo } = fanOut("\x1b[1;2R", true);
    expect(sentTo.map(([sessionId]) => sessionId)).toEqual([
      "src-session",
      "a-session",
      "b-session",
    ]);
  });
});

describe("looksLikeTerminalReply (#7760 fallback)", () => {
  it("recognises the terminal's own replies and focus reports", () => {
    for (const reply of [
      "\x1b[12;1R",
      "\x1b[24;80R",
      "\x1b[?62;22c",
      "\x1b[>0;276;0c",
      "\x1b[?0u",
      "\x1b[?2026;2$y",
      "\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\",
      "\x1b]10;rgb:ffff/ffff/ffff\x07",
      "\x1bP>|xterm.js(5.5.0)\x1b\\",
      "\x1bP1+r696e646e=5e5b5b3270\x1b\\",
      "\x1bP0+r\x1b\\",
      "\x1bP1$r0m\x1b\\",
      "\x1b[I",
      "\x1b[O",
      "\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?62;22c",
    ]) {
      expect(looksLikeTerminalReply(reply), JSON.stringify(reply)).toBe(true);
    }
  });

  it("leaves keys and text alone", () => {
    for (const input of [
      "",
      "ls\r",
      "a",
      "\x1b[A",
      "\x1b[1;2R", // Shift+F3
      "\x1b[1;5R", // Ctrl+F3
      "\x1b[97u",
      "\x1b[200~paste\x1b[201~",
      "\x1b[?62;22cls\r",
      "\x1b]11;?\x07",
      "\x1b",
      "\x1bOP",
    ]) {
      expect(looksLikeTerminalReply(input), JSON.stringify(input)).toBe(false);
    }
  });
});
