import { describe, expect, it } from "vitest";
import { splitHostForTruncation } from "./hostTruncation";
import {
  MIDDLE_TRUNCATION_TAIL_CHARS,
  cutMiddle,
  middleTruncationWordsBudget,
  minCutHead,
  nameSplitLadder,
  siblingTailBudget,
  tailLeavesHeadRoom,
  splitForMiddleTruncation,
  splitNameAmongSiblings,
  splitNameAmongSiblingsWithin,
  MIN_HEAD_READ_CHARS,
  splitNameForMiddleTruncation,
  splitNamesAmongSiblings,
} from "./middleTruncation";

describe("splitForMiddleTruncation (#6214)", () => {
  it("keeps the last characters as the tail", () => {
    expect(splitForMiddleTruncation("History macro be18cb12")).toEqual({
      head: "History macro ",
      tail: "be18cb12",
    });
    expect(MIDDLE_TRUNCATION_TAIL_CHARS).toBe(8);
  });

  it("leaves a label of at most twice the tail whole", () => {
    expect(splitForMiddleTruncation("sixteen-chars-xx")).toEqual({
      head: "sixteen-chars-xx",
      tail: "",
    });
    expect(splitForMiddleTruncation("abcdefgh", 0)).toEqual({ head: "abcdefgh", tail: "" });
  });

  it("splits on code points, never inside an emoji", () => {
    const parts = splitForMiddleTruncation("🚀🚀🚀🚀🚀abc", 3);
    expect(parts).toEqual({ head: "🚀🚀🚀🚀🚀", tail: "abc" });
  });
});

/** A small seeded generator, so the property runs are the same every time. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

const WORDS = [
  "Edge",
  "gateway",
  "in",
  "the",
  "Frankfurt",
  "datacenter",
  "rack",
  "Nightly",
  "backup",
  "of",
  "replica",
  "Postgres",
  "on",
  "production",
  "database",
  "Clean",
  "up",
  "every",
  "night",
  "🚀",
  "größe",
  "be18cb12",
];

/** Many prose labels: words of at most the budget, joined by one space. */
function proseLabels(count: number): string[] {
  const next = random(6388);
  return Array.from({ length: count }, () => {
    const n = 2 + Math.floor(next() * 9);
    return Array.from({ length: n }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" ");
  });
}

/** Many id-like tokens without spaces. */
function tokenLabels(count: number): string[] {
  const next = random(5827);
  const alphabet = "abcdef0123456789-_.";
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + Math.floor(next() * 40) }, () =>
      alphabet.charAt(Math.floor(next() * alphabet.length))
    ).join("")
  );
}

describe("splitForMiddleTruncation: never a gap, never a cut word (#6388)", () => {
  const prose = proseLabels(500);
  const tokens = tokenLabels(500);

  it("always rejoins to the text", () => {
    for (const text of [...prose, ...tokens]) {
      for (const tailChars of [1, 4, 8, 12]) {
        const { head, tail } = splitForMiddleTruncation(text, tailChars);
        expect(head + tail).toBe(text);
      }
    }
  });

  it('never leaves a space after the ellipsis ("… ")', () => {
    for (const text of [...prose, ...tokens]) {
      const { tail } = splitForMiddleTruncation(text);
      expect(tail, text).not.toMatch(/^\s/u);
      // What the cut label shows: the head ellipsized, then the tail.
      if (tail) expect(`…${tail}`, text).not.toContain("… ");
    }
  });

  it("never cuts a word of a text with spaces", () => {
    for (const text of prose) {
      const { head, tail } = splitForMiddleTruncation(text);
      if (!tail) continue;
      expect(head, text).toMatch(/\s$/u);
      expect(text.split(" ").slice(-tail.split(" ").length).join(" "), text).toBe(tail);
    }
  });

  it("keeps the tail within its budget", () => {
    for (const text of prose) {
      const { tail } = splitForMiddleTruncation(text);
      expect(Array.from(tail).length, text).toBeLessThanOrEqual(
        middleTruncationWordsBudget(MIDDLE_TRUNCATION_TAIL_CHARS)
      );
    }
    for (const text of tokens) {
      // A dotted host keeps its registrable domain, however long (#6415).
      if (splitHostForTruncation(text)) continue;
      const { tail } = splitForMiddleTruncation(text);
      // Whole segments (#6413): up to twice the tail, plus a kept "/".
      expect(Array.from(tail).length, text).toBeLessThanOrEqual(
        middleTruncationWordsBudget(MIDDLE_TRUNCATION_TAIL_CHARS) + 1
      );
    }
  });

  it("cuts the review's names between words", () => {
    expect(splitForMiddleTruncation("Edge gateway in the Frankfurt datacenter rack")).toEqual({
      head: "Edge gateway in the Frankfurt ",
      tail: "datacenter rack",
    });
    expect(splitForMiddleTruncation("Nightly backup of the Frankfurt database replica")).toEqual({
      head: "Nightly backup of the Frankfurt ",
      tail: "database replica",
    });
    expect(splitForMiddleTruncation("Production database in the east datacenter").tail).toBe(
      "datacenter"
    );
  });

  it("keeps the last characters of an id-like token", () => {
    expect(splitForMiddleTruncation("sys-pr-telnet-0d8db725")).toEqual({
      head: "sys-pr-telnet-",
      tail: "0d8db725",
    });
    // A long token at the end of prose is cut like one.
    expect(splitForMiddleTruncation("run sys-pr-telnet-0d8db725-aa11bb22").tail).toBe("aa11bb22");
  });

  it("never cuts a short host, keeping its port", () => {
    expect(splitForMiddleTruncation("socks5://localhost:1080")).toEqual({
      head: "socks5://",
      tail: "localhost:1080",
      wholeHead: true,
    });
    expect(splitForMiddleTruncation("tftp://192.168.1.20:6969")).toEqual({
      head: "tftp://",
      tail: "192.168.1.20:6969",
      wholeHead: true,
    });
    expect(splitForMiddleTruncation("[::1]:8080")).toEqual({ head: "[::1]:8080", tail: "" });
    // A long host keeps only its end, in whole segments (#6413).
    expect(splitForMiddleTruncation("build-server-01.example.com:22").tail).toBe("example.com:22");
  });
});

describe("splitNameForMiddleTruncation (#6413)", () => {
  it("splits a long name like splitForMiddleTruncation", () => {
    const name = "Production database replica in the Frankfurt datacenter";
    expect(splitNameForMiddleTruncation(name)).toEqual(splitForMiddleTruncation(name));
  });

  it("keeps the end of a name too short for the default tail", () => {
    expect(splitNameForMiddleTruncation("Deploy staging")).toEqual({
      head: "Deploy ",
      tail: "staging",
    });
    expect(splitNameForMiddleTruncation("Deploy and check").tail).toBe("check");
  });

  it("leaves a very short name whole", () => {
    expect(splitNameForMiddleTruncation("Dev")).toEqual({ head: "Dev", tail: "" });
  });
});

describe("splitForMiddleTruncation: whole segments in a token's tail (#6413)", () => {
  it("starts the tail after a separator", () => {
    expect(splitForMiddleTruncation("a-workspace-with-a-reasonably-long-name").tail).toBe(
      "long-name"
    );
  });

  it("keeps a URL's last path segment whole, with its slash", () => {
    expect(splitForMiddleTruncation("api.staging.example.com/v2/health/readiness").tail).toBe(
      "/readiness"
    );
    expect(splitForMiddleTruncation("documentation.internal.example.com/status").tail).toBe(
      "/status"
    );
  });

  it("falls back to the plain cut in a token without separators", () => {
    expect(splitForMiddleTruncation("abcdefghijklmnopqrstuvwxyz").tail).toBe("stuvwxyz");
  });
});

describe("splitForMiddleTruncation: one host rule (#6413, #6415)", () => {
  it("cuts a dotted host like the status bar does", () => {
    const text = "build-server-in-the-frankfurt-datacenter.example.com";
    expect(splitForMiddleTruncation(text)).toEqual(splitHostForTruncation(text));
    expect(splitForMiddleTruncation(text).tail).toBe("example.com");
  });
});

describe("splitNameAmongSiblings (#6452)", () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
  const both = [PROD, STAGING];

  it("keeps the word a name parts from its sibling by", () => {
    // Alone, the production name keeps only "cluster" and loses "production".
    expect(splitNameForMiddleTruncation(PROD).tail).toBe("cluster");
    expect(splitNameAmongSiblings(PROD, both)).toEqual({
      head: "Kubernetes exec for the Frankfurt ",
      tail: "production cluster",
    });
  });

  it("leaves a name whose tail already holds the difference as it is", () => {
    expect(splitNameAmongSiblings(STAGING, both)).toEqual(splitNameForMiddleTruncation(STAGING));
    expect(splitNameAmongSiblings(STAGING, both).tail).toBe("staging cluster");
  });

  it("cuts siblings consistently: each tail starts at the word they part at", () => {
    const tails = both.map((name) => splitNameAmongSiblings(name, both).tail);
    expect(tails).toEqual(["production cluster", "staging cluster"]);
  });

  it("splits a name alone when no sibling shares its start", () => {
    const names = [PROD, "Docker exec for the Amsterdam production cluster"];
    expect(splitNameAmongSiblings(PROD, names)).toEqual(splitNameForMiddleTruncation(PROD));
  });

  it("ignores a difference inside the first word, which the head always shows", () => {
    const names = ["Kubectl exec for the Frankfurt production cluster", PROD];
    expect(splitNameAmongSiblings(PROD, names)).toEqual(splitNameForMiddleTruncation(PROD));
  });

  it("keeps the plain tail when the differing word would overrun the budget", () => {
    const a = "Replica of the database in the extraordinarily-long-region-name zone";
    const b = "Replica of the database in the other zone";
    const parts = splitNameAmongSiblings(a, [a, b]);
    expect(Array.from(parts.tail).length).toBeLessThanOrEqual(siblingTailBudget());
    expect(parts).toEqual(splitNameForMiddleTruncation(a));
  });

  it("starts an id-like tail after the separator where siblings part", () => {
    const a = "sys-pr-telnet-0d8db725";
    const b = "sys-pr-ssh-0d8db725";
    expect(splitNameAmongSiblings(a, [a, b])).toEqual({
      head: "sys-pr-",
      tail: "telnet-0d8db725",
    });
  });

  it("keeps head + tail equal to the name and ignores the name itself", () => {
    for (const name of both) {
      const { head, tail } = splitNameAmongSiblings(name, [name, name, ...both]);
      expect(head + tail).toBe(name);
    }
    expect(splitNameAmongSiblings(PROD, [PROD])).toEqual(splitNameForMiddleTruncation(PROD));
  });

  it("never splits a short name or a short host's scheme differently", () => {
    expect(splitNameAmongSiblings("Release", ["Release", "Rebuild"])).toEqual({
      head: "Release",
      tail: "",
    });
    const host = "socks5://localhost:1080";
    expect(splitNameAmongSiblings(host, [host, "socks5://localhost:1081"])).toEqual(
      splitNameForMiddleTruncation(host)
    );
  });
});

describe('a sibling tail leaves its head room for its "…" (#6471)', () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
  const both = [PROD, STAGING];
  /** A monospace label: 7px per code point. */
  const measure = (text: string) => Array.from(text).length * 7;
  /** What a head squeezed into `room` minus its tail draws: "K" and no room for "…". */
  const drawn = (head: string, tail: string, room: number) => {
    const headRoom = room - measure(tail);
    if (measure(head) <= headRoom) return head + tail;
    const chars = Math.floor((headRoom - measure("…")) / 7);
    // Too narrow for even one character and "…": the browser clips the text bare.
    if (chars < 1)
      return (
        Array.from(head)
          .slice(0, Math.floor(headRoom / 7))
          .join("") + tail
      );
    // The real cut never ends its head on a space (snapHeadEnd).
    return `${Array.from(head).slice(0, chars).join("").trimEnd()}…${tail}`;
  };

  it("reproduces the bare stub: the sibling tail squeezes the head to `K`", () => {
    // The selected automation row at minimum sidebar width: room for 19 characters.
    const room = 19 * 7;
    const { head, tail } = splitNameAmongSiblings(PROD, both);
    expect(drawn(head, tail, room)).toBe("Kproduction cluster");
    expect(tailLeavesHeadRoom(head, tail, room, measure)).toBe(false);
  });

  it("falls back to the plain cut when the head would get less than `K…`", () => {
    const room = 19 * 7;
    const parts = splitNameAmongSiblingsWithin(PROD, both, room, measure);
    expect(parts).toEqual(splitNameForMiddleTruncation(PROD));
    expect(drawn(parts.head, parts.tail, room)).toBe("Kubernetes…cluster");
  });

  it("keeps the sibling tail while the head still draws a readable start and `…`", () => {
    const room = 23 * 7;
    const parts = splitNameAmongSiblingsWithin(PROD, both, room, measure);
    expect(parts.tail).toBe("production cluster");
    expect(drawn(parts.head, parts.tail, room)).toBe("Kube…production cluster");
  });

  it("gives up the sibling tail before the head shrinks to a stub (#6861)", () => {
    // `Ku…production cluster` fits, but two characters do not read as the name.
    const room = 21 * 7;
    const sibling = splitNameAmongSiblings(PROD, both);
    expect(drawn(sibling.head, sibling.tail, room)).toBe("Ku…production cluster");
    const parts = splitNameAmongSiblingsWithin(PROD, both, room, measure);
    expect(parts).toEqual(splitNameForMiddleTruncation(PROD));
    expect(drawn(parts.head, parts.tail, room)).toBe("Kubernetes ex…cluster");
  });

  it("keeps the sibling split when the whole name fits", () => {
    const room = measure(PROD);
    expect(splitNameAmongSiblingsWithin(PROD, both, room, measure)).toEqual(
      splitNameAmongSiblings(PROD, both)
    );
  });

  it("never leaves a cut head without its `…` at any width", () => {
    for (let chars = 12; chars < Array.from(PROD).length; chars++) {
      const room = chars * 7;
      const parts = splitNameAmongSiblingsWithin(PROD, both, room, measure);
      const shown = drawn(parts.head, parts.tail, room);
      // Only a plain tail too wide for its label is left, which is no sibling's doing.
      if (measure(minCutHead(parts.head)) + measure(parts.tail) > room) continue;
      expect(shown, `room ${chars}`).toContain("…");
    }
  });

  it("gives way from the plain tail to its last words before the head is a stub (#6861)", () => {
    const NIGHTLY = "Nightly backup of the Frankfurt database replica";
    const siblings = [NIGHTLY, "Nightly cleanup"];
    expect(
      nameSplitLadder(NIGHTLY, splitNameAmongSiblings(NIGHTLY, siblings)).map((p) => p.tail)
    ).toEqual(["database replica", "replica"]);
    // The selected automation row at the minimum sidebar width: `Ni…database replica`.
    const room = 19 * 7;
    const parts = splitNameAmongSiblingsWithin(NIGHTLY, siblings, room, measure);
    expect(drawn(parts.head, parts.tail, room)).toBe("Nightly bac…replica");
  });

  it("never ends in a tail that cuts a word of prose in two (run 50455569215)", () => {
    // `Frankfurt` is longer than the plain tail: no whole-word tail is that
    // short, so the ladder ends at the word, never at `rankfurt`.
    const LONG = "Postgres on the production database replica in Frankfurt";
    const tails = nameSplitLadder(LONG, splitNameForMiddleTruncation(LONG)).map((p) => p.tail);
    expect(tails).toEqual(["Frankfurt"]);
    // An id-like token at the end of prose still gives way to its segments.
    const ID = "History macro be18cb12-4f0a77c3-deadbeef";
    const idTails = nameSplitLadder(ID, splitNameForMiddleTruncation(ID)).map((p) => p.tail);
    expect(idTails[idTails.length - 1]).toBe(splitForMiddleTruncation(ID, 8, 8).tail);
  });

  it("lists each shorter tail once, and only the split of a name that is not cut", () => {
    expect(nameSplitLadder(PROD, splitNameAmongSiblings(PROD, both)).map((p) => p.tail)).toEqual([
      "production cluster",
      "cluster",
    ]);
    expect(nameSplitLadder("Release", { head: "Release", tail: "" })).toEqual([
      { head: "Release", tail: "" },
    ]);
  });

  it("keeps whole code points in the minimum head", () => {
    expect(minCutHead("🚀🛰️ Launch")).toBe("🚀🛰️…");
    expect(minCutHead("🚀 Launch")).toBe("🚀 La…");
  });

  it("never ends the minimum head on a space", () => {
    expect(minCutHead("Run the job")).toBe("Run…");
  });
});

describe("a dotted host in a tight label keeps a readable head (#9067)", () => {
  const HOST = "ops@build-server-frankfurt-0d8db725.example.com";
  /** A monospace label: 7px per code point. */
  const measure = (text: string) => Array.from(text).length * 7;
  /**
   * What the label draws: the head cut to its room before the tail, with `…`;
   * the real cut never ends its head on a joint (snapHeadEnd).
   */
  const drawn = (head: string, tail: string, room: number) => {
    const headRoom = room - measure(tail);
    if (measure(head) <= headRoom) return head + tail;
    const chars = Math.max(0, Math.floor((headRoom - measure("…")) / 7));
    const cut = Array.from(head)
      .slice(0, chars)
      .join("")
      .replace(/[\s.-]+$/u, "");
    return `${cut}…${tail}`;
  };
  const within = (text: string, chars: number) =>
    splitNameAmongSiblingsWithin(text, [text], chars * 7, measure);

  it("gives the domain tail shorter rungs at each dot", () => {
    const first = splitNameForMiddleTruncation(HOST);
    expect(nameSplitLadder(HOST, first).map((p) => p.tail)).toEqual(["example.com", "com"]);
    const UK = "deploy@build-server-frankfurt.example.co.uk:2222";
    expect(nameSplitLadder(UK, splitNameForMiddleTruncation(UK)).map((p) => p.tail)).toEqual([
      "example.co.uk:2222",
      "co.uk:2222",
      "uk:2222",
    ]);
  });

  it("keeps a head of at least four characters and a tail that starts at a dot", () => {
    // The connect button at the minimum sidebar width: `o…example.com` before.
    const parts = within(HOST, 13);
    const shown = drawn(parts.head, parts.tail, 13 * 7);
    expect(shown).toBe("ops@build…com");
    expect(parts.head.endsWith(".")).toBe(true);
    expect(shown.indexOf("…")).toBeGreaterThanOrEqual(MIN_HEAD_READ_CHARS);
    for (let chars = 12; chars < Array.from(HOST).length; chars++) {
      const cut = within(HOST, chars);
      const out = drawn(cut.head, cut.tail, chars * 7);
      expect(cut.head.endsWith("."), `room ${chars}`).toBe(true);
      if (out.includes("…")) expect(out.indexOf("…"), `room ${chars}`).toBeGreaterThanOrEqual(4);
    }
  });

  it("keeps the whole domain while it leaves the head room", () => {
    const parts = within("openwrt.lab.build-server.example.com", 20);
    expect(parts.tail).toBe("example.com");
    expect(drawn(parts.head, parts.tail, 20 * 7)).toBe("openwrt…example.com");
    const tight = within("openwrt.lab.build-server.example.com", 15);
    expect(drawn(tight.head, tight.tail, 15 * 7)).toBe("openwrt.lab…com");
  });

  it("leaves the ladder of anything that is not a long dotted host as it was", () => {
    const ladder = (text: string) =>
      nameSplitLadder(text, splitNameForMiddleTruncation(text)).map((p) => p.tail);
    // An id-like token, a path, prose and a short host gain no rung.
    expect(ladder("zzqx-build-server-frankfurt-0d8db725")).toEqual(["0d8db725"]);
    expect(ladder("/var/log/nginx/access.log.2026-12-08")).toEqual(["2026-12-08"]);
    expect(ladder("socks5://openwrt.lab:1080")).toEqual(["openwrt.lab:1080"]);
    expect(ladder("deploy@192.168.100.200")).toEqual(["192.168.100.200"]);
    expect(ladder("Nightly backup of the Frankfurt database replica")).toEqual([
      "database replica",
      "replica",
    ]);
    expect(ladder("quarterly-report-for-the-datacenter-final.pdf")).not.toContain("pdf");
  });
});

describe("a user@host whose whole host is its tail keeps the user (#9897)", () => {
  const HOST = "ops@newhost.example";
  /** A monospace label: 7px per code point. */
  const measure = (text: string) => Array.from(text).length * 7;
  /** What the label draws: the head cut to its room before the tail, with `…`. */
  const drawn = (head: string, tail: string, room: number) => {
    const headRoom = room - measure(tail);
    if (measure(head) <= headRoom) return head + tail;
    const chars = Math.max(0, Math.floor((headRoom - measure("…")) / 7));
    const cut = Array.from(head)
      .slice(0, chars)
      .join("")
      .replace(/[\s.-]+$/u, "");
    return `${cut}…${tail}`;
  };
  const within = (text: string, chars: number) =>
    splitNameAmongSiblingsWithin(text, [text], chars * 7, measure);

  it("gives the host a shorter rung at its dot", () => {
    const ladder = (text: string) =>
      nameSplitLadder(text, splitNameForMiddleTruncation(text)).map((p) => p.tail);
    expect(ladder(HOST)).toEqual([
      "newhost.example",
      "example",
      // Then fewer of its last characters, so the user still fits.
      "xample",
      "ample",
      "mple",
      "ple",
    ]);
    expect(ladder("ops@newhost.example:2222").slice(0, 3)).toEqual([
      "newhost.example:2222",
      "example:2222",
      "xample:2222",
    ]);
    expect(ladder("ops@newhost.example:2222").slice(-1)).toEqual(["ple:2222"]);
    // A short host and an IP address are still never cut in their middle (#6388).
    expect(ladder("ops@db.example")).toEqual(["db.example"]);
    expect(ladder("deploy@192.168.100.200")).toEqual(["192.168.100.200"]);
  });

  it("keeps the user and the host's end, with a … wherever it is cut", () => {
    // The connect button at the minimum sidebar width: `newhost.exam` before.
    for (let chars = 8; chars < Array.from(HOST).length; chars++) {
      const cut = within(HOST, chars);
      const out = drawn(cut.head, cut.tail, chars * 7);
      expect(out.startsWith("ops@"), `room ${chars}: ${out}`).toBe(true);
      expect(HOST.endsWith(cut.tail) && cut.tail.length >= 3, `room ${chars}: ${out}`).toBe(true);
      expect(out.includes("…"), `room ${chars}: ${out}`).toBe(true);
    }
    expect(drawn(within(HOST, 14).head, within(HOST, 14).tail, 14 * 7)).toBe("ops@ne…example");
    // The host's whole last label while it leaves the user room, then its end.
    expect(drawn(within(HOST, 12).head, within(HOST, 12).tail, 12 * 7)).toBe("ops@…example");
    expect(drawn(within(HOST, 11).head, within(HOST, 11).tail, 11 * 7)).toBe("ops@…xample");
    expect(within(HOST, 19).tail).toBe("newhost.example");
  });
});

describe("splitNamesAmongSiblings: one pass per level (#6585)", () => {
  const PROD = "Kubernetes exec for the Frankfurt production cluster";
  const STAGING = "Kubernetes exec for the Frankfurt staging cluster";
  const ARCHIVE = "Kubernetes exec for the Frankfurt archive cluster";

  /** Every name split the per-row way, for comparison. */
  function perRow(names: readonly string[], tailChars?: number) {
    return new Map(names.map((name) => [name, splitNameAmongSiblings(name, names, tailChars)]));
  }

  // The #6452 / #6461 fixtures: the level split must cut exactly as before.
  const fixtures: readonly (readonly string[])[] = [
    [PROD, STAGING],
    [PROD, STAGING, ARCHIVE],
    [PROD, STAGING, "Clusters"],
    [PROD, PROD, STAGING],
    [PROD],
    ["Release", "Rebuild"],
    ["socks5://localhost:1080", "socks5://localhost:1081"],
    ["Deploy staging", "Deploy production", "Deploy"],
    ["prod-db-primary-eu-west-1", "prod-db-replica-eu-west-1", "prod-db-primary-us-east-1"],
    ["Kubernetes", "Kubernetes exec", "Kubernetes exec for the Frankfurt production cluster"],
    ["Café für Entwicklung Produktion", "Café für Entwicklung Staging-Umgebung"],
    ["🚀 Rocket launch control east", "🚀 Rocket launch control west"],
    [],
  ];

  it.each(fixtures.map((names) => [names.join(" | ") || "(empty)", names] as const))(
    "gives the per-row parts for %s",
    (_label, names) => {
      expect(splitNamesAmongSiblings(names)).toEqual(perRow(names));
    }
  );

  it("gives the per-row parts for any tail length", () => {
    const names = [PROD, STAGING, ARCHIVE, "Kubernetes exec for the Berlin production cluster"];
    for (const tailChars of [0, 3, 8, 12, 20]) {
      expect(splitNamesAmongSiblings(names, tailChars)).toEqual(perRow(names, tailChars));
    }
  });

  it("gives the per-row parts for generated lists", () => {
    // A seeded generator: names built from few words share starts often.
    let seed = 6585;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const words = ["prod", "staging", "db", "cluster", "eu-west", "Frankfurt", "a", "web.01", "x"];
    const joints = [" ", "-", ".", "/", ":", "_"];
    for (let round = 0; round < 200; round++) {
      const names = Array.from({ length: 1 + next(12) }, () => {
        let name = words[next(words.length)];
        const count = next(6);
        for (let i = 0; i < count; i++) {
          name += joints[next(joints.length)] + words[next(words.length)];
        }
        return name;
      });
      expect(splitNamesAmongSiblings(names)).toEqual(perRow(names));
    }
  });

  it("splits a large level in linear time, not per sibling pair", () => {
    const names = Array.from(
      { length: 2000 },
      (_, i) => `Kubernetes exec for the Frankfurt production cluster ${i}`
    );
    const splits = splitNamesAmongSiblings(names);
    expect(splits.size).toBe(2000);
    expect(splits.get(names[7])).toEqual(splitNameAmongSiblings(names[7], names));
  });
});

describe("cutMiddle (#8082)", () => {
  it("leaves text within the limit alone", () => {
    expect(cutMiddle("make deploy", 20)).toBe("make deploy");
  });

  it("cuts prose between words, keeping its end", () => {
    const cut = cutMiddle("wait until the build finished successfully · 60 s", 30);
    expect(Array.from(cut).length).toBeLessThanOrEqual(30);
    expect(cut).toMatch(/^wait until the.*…\S.*60 s$/u);
    expect(cut).not.toMatch(/… /);
    expect(cut).not.toMatch(/ …/);
  });

  it("keeps the last segment of a path", () => {
    const cut = cutMiddle("/var/folders/b0/5k7z8ghx265gvbt_xph1trvh0000gn/T/report", 30);
    expect(Array.from(cut).length).toBeLessThanOrEqual(30);
    expect(cut).toMatch(/^\/var\/folders.*…\/report$/);
  });

  it("never passes a small limit", () => {
    for (const max of [1, 2, 5, 9]) {
      expect(Array.from(cutMiddle("abcdefghijklmnopqrstuvwxyz", max)).length).toBeLessThanOrEqual(
        max
      );
    }
  });

  it("does not split an emoji", () => {
    const cut = cutMiddle("😀".repeat(30), 11);
    expect(Array.from(cut).length).toBe(11);
    expect(cut).toMatch(/^😀+…😀+$/u);
  });
});

describe("a tail that keeps several words gives way word by word (#9979)", () => {
  const NAME = "build-primary-eu-west";
  /** A monospace label: 7px per code point. */
  const measure = (text: string) => Array.from(text).length * 7;
  /** What the label draws: the head cut to its room before the tail, with `…`. */
  const drawn = (head: string, tail: string, room: number) => {
    const headRoom = room - measure(tail);
    if (measure(head) <= headRoom) return head + tail;
    const chars = Math.max(0, Math.floor((headRoom - measure("…")) / 7));
    const cut = Array.from(head)
      .slice(0, chars)
      .join("")
      .replace(/[\s._-]+$/u, "");
    return `${cut}…${tail}`;
  };
  const within = (text: string, chars: number) =>
    splitNameAmongSiblingsWithin(text, [text], chars * 7, measure);
  const ladder = (text: string) =>
    nameSplitLadder(text, splitNameForMiddleTruncation(text)).map((p) => p.tail);

  it("offers the tail's last words as shorter rungs", () => {
    expect(splitNameForMiddleTruncation(NAME).tail).toBe("primary-eu-west");
    expect(ladder(NAME)).toEqual(["primary-eu-west", "eu-west", "west"]);
    expect(ladder("build-secondary-us-east")).toEqual(["us-east", "east"]);
    expect(ladder("nightly_backup_frankfurt_eu_west")).toEqual(["eu_west", "west"]);
  });

  it("keeps a readable head and its … at every width", () => {
    // A layout designer tab at a 160px panel: `tprimary-eu-west` before.
    expect(drawn(within(NAME, 13).head, within(NAME, 13).tail, 13 * 7)).toBe("build…eu-west");
    expect(drawn(within(NAME, 9).head, within(NAME, 9).tail, 9 * 7)).toBe("buil…west");
    for (let chars = 9; chars < Array.from(NAME).length; chars++) {
      const cut = within(NAME, chars);
      const out = drawn(cut.head, cut.tail, chars * 7);
      expect(NAME.endsWith(cut.tail), `room ${chars}: ${out}`).toBe(true);
      expect(out.includes("…"), `room ${chars}: ${out}`).toBe(true);
      expect(out.indexOf("…"), `room ${chars}: ${out}`).toBeGreaterThanOrEqual(MIN_HEAD_READ_CHARS);
    }
    // Room for the whole name: nothing is cut.
    expect(within(NAME, 21).tail).toBe("primary-eu-west");
  });

  it("gives no rung that is a number, a stub or part of a host", () => {
    expect(ladder("/var/log/nginx/access.log.2026-12-08")).toEqual(["2026-12-08"]);
    expect(ladder("zzqx-build-server-frankfurt-0d8db725")).toEqual(["0d8db725"]);
    expect(ladder("release-pipeline-for-ab-cd")).not.toContain("cd");
    expect(ladder("socks5://openwrt.lab:1080")).toEqual(["openwrt.lab:1080"]);
    // Prose keeps its whole-word rungs as before.
    expect(ladder("Nightly backup of the Frankfurt database replica")).toEqual([
      "database replica",
      "replica",
    ]);
  });
});
