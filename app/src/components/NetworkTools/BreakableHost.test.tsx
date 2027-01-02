/**
 * Host names and addresses in the result tables break only at label
 * boundaries (#10078): after a "." (and a ":" in IPv6 or host:port), never
 * inside a label such as "ae-12" or "net". Copy still gives the plain text.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { BreakableHost, hostBreakParts } from "./BreakableHost";

let container: HTMLDivElement;
let root: Root;

function render(text: string) {
  act(() => root.render(<BreakableHost text={text} />));
}

/** The text between break opportunities, in order. */
function runs(): string[] {
  const out: string[] = [""];
  const walk = (node: Node) => {
    if (node.nodeName === "WBR") {
      out.push("");
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      out[out.length - 1] += node.textContent ?? "";
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(container);
  return out;
}

describe("hostBreakParts (#10078)", () => {
  it("joins back to the exact input", () => {
    for (const text of [
      "ae-12.core1.fra.isp.example.net",
      "2606:2800:21f:cb07:6820:80da:af6b:8b2c",
      "[::1]:8080",
      "v=spf1 include:_spf.example.com ~all",
      "",
      "example.com.",
    ]) {
      expect(
        hostBreakParts(text)
          .map((p) => p.text)
          .join("")
      ).toBe(text);
    }
  });

  it("breaks only after dots and colons", () => {
    const parts = hostBreakParts("ae-12.core1.fra.isp.example.net");
    expect(parts.map((p) => p.text)).toEqual([
      "ae-12.",
      "core1.",
      "fra.",
      "isp.",
      "example.",
      "net",
    ]);
    expect(parts.map((p) => p.breakAfter)).toEqual([true, true, true, true, true, false]);
    expect(hostBreakParts("fe80::1").map((p) => p.text)).toEqual(["fe80:", ":", "1"]);
  });

  it("keeps a label whole, but lets one very long token break anywhere", () => {
    const token = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA";
    const parts = hostBreakParts(`p=${token}`);
    expect(parts).toHaveLength(1);
    expect(parts[0].keep).toBe(false);
    expect(hostBreakParts("ae-12.net")[0].keep).toBe(true);
  });

  it("leaves spaces as ordinary break points", () => {
    const parts = hostBreakParts("10 mail.example.com");
    expect(parts.map((p) => p.text)).toEqual(["10", " ", "mail.", "example.", "com"]);
    expect(parts.find((p) => p.text === " ")?.keep).toBe(false);
  });
});

describe("BreakableHost (#10078)", () => {
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("offers a break after each dot and nowhere inside a label", () => {
    render("ae-12.core1.fra.isp.example.net");
    expect(runs()).toEqual(["ae-12.", "core1.", "fra.", "isp.", "example.", "net"]);
    // Each label is kept whole, so the hyphen in "ae-12" is not a break either.
    const labels = Array.from(container.querySelectorAll(".network-panel__host-label"));
    expect(labels.map((l) => l.textContent)).toContain("ae-12.");
  });

  it("offers a break after each colon of an IPv6 address", () => {
    render("2606:2800:21f:cb07::1");
    expect(runs()).toEqual(["2606:", "2800:", "21f:", "cb07:", ":", "1"]);
  });

  it("copies as the plain text, with no inserted characters", () => {
    const text = "ae-12.core1.fra.isp.example.net";
    render(text);
    expect(container.textContent).toBe(text);
    const range = document.createRange();
    range.selectNodeContents(container);
    expect(range.toString()).toBe(text);
    // No zero-width space, soft hyphen or non-breaking hyphen slipped in.
    for (const code of [0x200b, 0x00ad, 0x2011]) {
      expect(container.textContent).not.toContain(String.fromCharCode(code));
    }
  });
});
