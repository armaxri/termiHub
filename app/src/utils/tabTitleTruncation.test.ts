import { describe, it, expect } from "vitest";
import {
  fitTabTitle,
  splitTabCounter,
  splitTabTitle,
  tabTitleLeadShared,
  tabTitleMinLead,
  tabTitleSharedWords,
  tabTitleTailOptions,
  tabSerialPort,
  tabTooltipTitle,
  TAB_TITLE_TAIL_CHARS,
  TAB_TITLE_WORDS_CHARS,
} from "./tabTitleTruncation";

describe("splitTabTitle (#5827)", () => {
  it("keeps the unique end of an id-like name in the tail", () => {
    expect(splitTabTitle("sys-pr-telnet-0d8db725")).toEqual({
      head: "sys-pr-telnet-",
      tail: "0d8db725",
    });
  });

  it("keeps the duplicate counter in the tail, after the end of the name", () => {
    expect(splitTabTitle("sys-pr-ssh-dup-0d8db725 (2)")).toEqual({
      head: "sys-pr-ssh-dup-",
      tail: "0d8db725 (2)",
    });
  });

  it("moves only the counter of a short name into the tail", () => {
    expect(splitTabTitle("web (12)")).toEqual({ head: "web", tail: " (12)" });
  });

  it("does not split a short name", () => {
    expect(splitTabTitle("Lab switch")).toEqual({ head: "Lab switch", tail: "" });
    expect(splitTabTitle("")).toEqual({ head: "", tail: "" });
  });

  it("does not treat a parenthesised word as a counter", () => {
    // Cut between words (#6388), never inside `question`.
    const { tail } = splitTabTitle("Startup question (zsh)");
    expect(tail).toBe("(zsh)");
  });

  it("cuts a prose title between words, with no space after the ellipsis (#6388)", () => {
    expect(splitTabTitle("Production database in the east datacenter")).toEqual({
      head: "Production database in the east ",
      tail: "datacenter",
    });
    expect(splitTabTitle("Nightly backup of the Frankfurt replica (2)")).toEqual({
      head: "Nightly backup of the Frankfurt ",
      tail: "replica (2)",
    });
  });

  it("never cuts a surrogate pair in half", () => {
    const title = "release-dashboard-🚀🚀🚀🚀🚀🚀🚀🚀";
    const { head, tail } = splitTabTitle(title);
    expect(head + tail).toBe(title);
    expect(Array.from(tail)).toHaveLength(TAB_TITLE_TAIL_CHARS);
    expect(tail).toBe("🚀".repeat(8));
  });

  it("keeps an agent tab's whole name in the head and its shell suffix in the tail (#5956)", () => {
    expect(splitTabTitle("sys-pr-agent-8829f19f · bash")).toEqual({
      head: "sys-pr-agent-8829f19f",
      tail: " · bash",
    });
    expect(splitTabTitle("pi · zsh (2)")).toEqual({ head: "pi", tail: " · zsh (2)" });
    expect(splitTabTitle("build-host · WSL: Ubuntu")).toEqual({
      head: "build-host",
      tail: " · WSL: Ubuntu",
    });
  });

  it("does not treat long text after a middle dot as a shell suffix", () => {
    const title = "release notes · draft for the quarterly review";
    const { head, tail } = splitTabTitle(title);
    expect(tail).toBe("review");
    expect(Array.from(tail).length).toBeLessThanOrEqual(TAB_TITLE_WORDS_CHARS);
    expect(head + tail).toBe(title);
  });

  it("always rejoins to the full title", () => {
    for (const title of [
      "a",
      "Production database replica 12",
      "x".repeat(40) + " (3)",
      "agent-1 · bash (4)",
    ]) {
      const { head, tail } = splitTabTitle(title);
      expect(head + tail).toBe(title);
    }
  });
});

describe("splitTabCounter (#6736)", () => {
  it("splits the duplicate counter off the name", () => {
    expect(splitTabCounter("sys-pr-tab-l-a4ed0cbd (2)")).toEqual({
      name: "sys-pr-tab-l-a4ed0cbd",
      counter: " (2)",
    });
    expect(splitTabCounter("Production replica 4 (12)")).toEqual({
      name: "Production replica 4",
      counter: " (12)",
    });
  });

  it("leaves a title without a counter, or only a counter, whole", () => {
    expect(splitTabCounter("web")).toEqual({ name: "web", counter: "" });
    expect(splitTabCounter("build(2)")).toEqual({ name: "build(2)", counter: "" });
    expect(splitTabCounter(" (2)")).toEqual({ name: " (2)", counter: "" });
  });

  it("cuts a twin's name the same way as its sibling's in the same room", () => {
    const width = (text: string) => text.length * 7;
    const name = "sys-pr-tab-label-2f3a243a";
    const twin = splitTabCounter(`${name} (2)`);
    const room = 120;
    // The counter takes its own slot: the name gets the same room as the twin's.
    const a = fitTabTitle(name, room, width, [twin.name]);
    const b = fitTabTitle(twin.name, room, width, [name]);
    expect(b).toEqual(a);
  });
});

describe("tabSerialPort / tabTooltipTitle (#5827)", () => {
  it("reads the port of a direct and an agent serial session", () => {
    expect(tabSerialPort({ type: "serial", config: { port: "/dev/ttyUSB0" } })).toBe(
      "/dev/ttyUSB0"
    );
    expect(
      tabSerialPort({
        type: "remote-session",
        config: { sessionType: "serial", port: "COM3", agentId: "a1" },
      })
    ).toBe("COM3");
  });

  it("has no port for other sessions or a blank port", () => {
    expect(tabSerialPort({ type: "ssh", config: { host: "h", port: 22 } })).toBeUndefined();
    expect(tabSerialPort({ type: "serial", config: { port: "  " } })).toBeUndefined();
    expect(tabSerialPort(undefined)).toBeUndefined();
  });

  it("appends the port to the tooltip unless the title names it", () => {
    const serial = { type: "serial", config: { port: "/dev/ttyS1" } } as const;
    expect(tabTooltipTitle("bench", serial)).toBe("bench · /dev/ttyS1");
    expect(tabTooltipTitle("ttyS1 at /dev/ttyS1", serial)).toBe("ttyS1 at /dev/ttyS1");
    expect(tabTooltipTitle("web", null)).toBe("web");
  });

  it("names the agent of an agent connection editor unless the title does (#10234)", () => {
    expect(tabTooltipTitle("Edit: Bench", null, "Raspberry Pi")).toBe(
      "Edit: Bench on Raspberry Pi"
    );
    expect(tabTooltipTitle("New connection on Raspberry Pi", null, "Raspberry Pi")).toBe(
      "New connection on Raspberry Pi"
    );
  });
});

describe("agent setup tabs (#5980)", () => {
  it("shortens the agent name from its end, like an agent shell tab", () => {
    expect(splitTabTitle("Setup: sys-pr-agent-24ef8dc4")).toEqual({
      head: "Setup: sys-pr-agent-24ef8dc4",
      tail: "",
    });
    expect(splitTabTitle("Setup: sys-pr-agent-24ef8dc4 (2)")).toEqual({
      head: "Setup: sys-pr-agent-24ef8dc4",
      tail: " (2)",
    });
  });
});

describe("fitTabTitle (#6403)", () => {
  /** A monospace stand-in for the tab font: every character 6px wide. */
  const width = (text: string) => Array.from(text).length * 6;
  const TITLE = "Production database replica eu-central 4";

  it("offers whole-word tails, longest first, then none", () => {
    // A hyphenated word may give way at its hyphen too (#6403 review).
    expect(tabTitleTailOptions(TITLE).map((o) => o.tail)).toEqual([
      "eu-central 4",
      "central 4",
      "4",
      "",
    ]);
    for (const o of tabTitleTailOptions(TITLE)) expect(o.head + o.tail).toBe(TITLE);
  });

  it("keeps the agent shell suffix whole or drops it, never cuts it", () => {
    expect(tabTitleTailOptions("Raspberry Pi in the lab · bash (2)").map((o) => o.tail)).toEqual([
      " · bash (2)",
      " (2)",
      "",
    ]);
  });

  it("never drops the unique end of an id-like name", () => {
    expect(tabTitleTailOptions("sys-pr-telnet-0d8db725").map((o) => o.tail)).toEqual(["0d8db725"]);
  });

  it("leaves a title that fits as it is split", () => {
    expect(fitTabTitle(TITLE, width(TITLE), width).parts).toEqual(splitTabTitle(TITLE));
  });

  it("keeps the whole tail while the first word still shows before it", () => {
    const room = width("Production…") + width("eu-central 4");
    expect(fitTabTitle(TITLE, room, width).parts.tail).toBe("eu-central 4");
  });

  it("shortens the tail a word at a time while the first word shows", () => {
    const room = width("Production…") + width("eu-central 4") - 1;
    expect(fitTabTitle(TITLE, room, width).parts).toEqual({
      head: "Production database replica eu-",
      tail: "central 4",
    });
  });

  it("shortens the first word before giving up the distinguishing tail (#6403 review)", () => {
    // "4" alone tells the tab apart: it stays while the first word gives way.
    const room = width("Production…4") - 1;
    expect(fitTabTitle(TITLE, room, width).parts.tail).toBe("4");
    expect(fitTabTitle(TITLE, width("…4"), width).parts.tail).toBe("4");
    // Only when not even "…" fits beside it is the tail dropped.
    expect(fitTabTitle(TITLE, width("…4") - 1, width).parts).toEqual({ head: TITLE, tail: "" });
  });

  it("keeps a tail shared by another tab only beside a longer one", () => {
    const others = ["Staging database replica us-east 4"];
    // "4" is shared, so "central 4" stays and the first word gives way.
    const room = width("Prod…central 4");
    expect(fitTabTitle(TITLE, room, width, others).parts.tail).toBe("central 4");
  });

  it("asks for a short lead, the ellipsis and the distinguishing tail", () => {
    expect(fitTabTitle(TITLE, 0, width).floor).toBe(width("Prod…4"));
    const others = ["Staging database replica eu-central 5", "Staging database us-east 4"];
    expect(fitTabTitle(TITLE, 0, width, others).floor).toBe(width("Prod…central 4"));
    // "4" does not match the end of "14".
    expect(fitTabTitle(TITLE, 0, width, ["Staging database replica eu-central 14"]).floor).toBe(
      width("Prod…4")
    );
  });

  it("keeps four letters of a start that differs under a cap, with a shorter end (#6443)", () => {
    const others = ["Staging database replica us-east 4"];
    const roomy = width("Prod…central 4");
    // No other "Prod…" tab ends in 4: "Prod…4", never "P…central 4".
    expect(fitTabTitle(TITLE, 0, width, others, roomy - 12).floor).toBe(width("Prod…4"));
    expect(fitTabTitle(TITLE, 0, width, others, 0).floor).toBe(width("Prod…4"));
    expect(fitTabTitle(TITLE, 0, width, others, 999).floor).toBe(roomy);
  });

  it("caps the first word a roomy tab keeps at ten characters", () => {
    const long = "Productiondatabasereplica in eu-central 4";
    const room = width("Production…eu-central 4");
    expect(fitTabTitle(long, room, width).parts.tail).toBe("eu-central 4");
  });

  it("asks an id-like name for a few leading characters and its whole tail", () => {
    expect(fitTabTitle("sys-pr-telnet-0d8db725", 0, width).floor).toBe(width("sys-…0d8db725"));
  });

  describe("a start every other tab shares (#6410)", () => {
    const others = [5, 6, 7].map((n) => `Production database replica eu-central ${n}`);

    it("is dropped: a narrow tab shows only … and its end", () => {
      const fit = fitTabTitle(TITLE, width("Prod…central 4"), width, others);
      expect(fit.parts).toEqual({
        head: "Production database replica ",
        tail: "eu-central 4",
        elided: true,
      });
      // The floor keeps a word with the number (#6443): `…central 4`, not `…4`.
      expect(fit.floor).toBe(width("…central 4"));
    });

    it("gives the room to the longest tail that fits, down to the distinguishing one", () => {
      expect(fitTabTitle(TITLE, width("…central 4"), width, others).parts.tail).toBe("central 4");
      expect(fitTabTitle(TITLE, width("…4"), width, others).parts.tail).toBe("4");
    });

    it("keeps a tail beside a tab that ends the same way", () => {
      const mixed = [...others, "Production database replica us-east 4"];
      expect(fitTabTitle(TITLE, 0, width, mixed).floor).toBe(width("…central 4"));
    });

    it("is kept where it tells a tab apart", () => {
      const fit = fitTabTitle(TITLE, width("Prod…4"), width, [...others, "Staging db 9"]);
      expect(fit.parts.elided).toBeUndefined();
      expect(tabTitleLeadShared(TITLE, [...others, "Staging db 9"])).toBe(false);
      expect(tabTitleLeadShared(TITLE, [])).toBe(false);
    });

    it("is shown whole when the whole title fits", () => {
      expect(fitTabTitle(TITLE, width(TITLE), width, others).parts).toEqual(splitTabTitle(TITLE));
    });

    it("drops a shared id-like start too", () => {
      const ids = ["sys-pr-telnet-0d8db725", "sys-pr-telnet-91aa03c2"];
      const fit = fitTabTitle(ids[0], width("sys-…0d8db725"), width, [ids[1]]);
      expect(fit.parts).toMatchObject({ tail: "0d8db725", elided: true });
    });
  });

  it("keeps a start that differs and trims the end instead (#6443)", () => {
    const title = "Production database replica eu-central 5";
    const others = [
      "Staging database replica us-east 5",
      "Production database replica eu-central 4",
    ];
    // "Prod…central 5" is over the cap: "Prod…5" tells it from "Prod…4" and
    // "Stag…5", where a bare "…central 5" would hide production vs staging.
    const cap = width("…central 5");
    const fit = fitTabTitle(title, cap, width, others, cap);
    expect(fit.floor).toBe(width("Prod…5"));
    expect(fit.parts).toEqual({ head: "Production database replica eu-central ", tail: "5" });
  });

  it("never cuts a start that differs below four letters, even over the cap (#6443)", () => {
    const title = "Staging database replica us-east 4";
    const others = [
      "Production database replica eu-central 4",
      "Staging database replica us-east 5",
      "Production database replica eu-central 5",
    ];
    const fit = fitTabTitle(title, width("Stag…4"), width, others, width("St…4"));
    expect(fit.floor).toBe(width("Stag…4"));
    expect(fit.parts).toEqual({ head: "Staging database replica us-east ", tail: "4" });
    // Narrower than that the tab keeps its start, ellipsized from its end.
    expect(fitTabTitle(title, width("St…4"), width, others).parts.elided).toBeUndefined();
  });

  it("keeps four letters before the end of a squeezed file name (#6443)", () => {
    const file = "quarterly-report-amsterdam-v7.pdf";
    const { tail } = splitTabTitle(file);
    const others = ["Minutes of the infrastructure review meeting 2026-12-08.md"];
    expect(fitTabTitle(file, 0, width, others, 0).floor).toBe(width(`quar…${tail}`));
  });

  it("keeps a short first word whole as the least start (#6443)", () => {
    expect(tabTitleMinLead("DB primary eu 4")).toBe("DB");
    expect(tabTitleMinLead("Production database")).toBe("Prod");
    expect(tabTitleMinLead("q4-report.pdf")).toBe("q4-r");
    expect(tabTitleMinLead("zsh")).toBe("zsh");
  });

  it("keeps four start letters and a whole end in wider fonts, never on a pixel's margin (#6441)", () => {
    // Linux CI draws these titles about a twentieth wider than macOS, in
    // fractional pixels: whatever room is short, the start stays four letters
    // and the end shown is whole and tells the tab apart.
    const wide = (text: string) => Array.from(text).length * 6.375;
    const title = "Production database replica eu-central 5";
    const others = [1, 2, 3, 4, 5]
      .flatMap((n) => [
        `Production database replica eu-central ${n}`,
        `Staging database replica us-east ${n}`,
      ])
      .filter((t) => t !== title);
    const full = wide("Prod…central 5");
    for (const available of [full + 0.5, full, full - 0.5, wide("…central 5"), wide("Prod…5")]) {
      const { parts } = fitTabTitle(title, available, wide, others, available);
      expect(parts.elided, `at ${available}px`).toBeUndefined();
      expect(["central 5", "5"], `at ${available}px`).toContain(parts.tail);
      expect(parts.head.startsWith("Prod")).toBe(true);
    }
    expect(fitTabTitle(title, full - 0.5, wide, others).parts.tail).toBe("5");
    expect(fitTabTitle(title, full, wide, others).parts.tail).toBe("central 5");
  });

  it("asks a short title only for its own width", () => {
    expect(fitTabTitle("zsh", 0, width).floor).toBe(width("zsh"));
  });
});

describe("titles that share whole leading words, then differ (#8470)", () => {
  const width = (text: string) => Array.from(text).length * 6;
  const EDITORS = [
    "Edit: Throwaway Ubuntu",
    "Edit: Running web container",
    "Edit: Bench console",
    "Edit: Package mirror",
    "Edit: Ubuntu on WSL",
  ];
  const fitOf = (title: string, room: number) =>
    fitTabTitle(
      title,
      room,
      width,
      EDITORS.filter((t) => t !== title)
    );

  it("finds the shared words as one exact string", () => {
    expect(tabTitleSharedWords(EDITORS[0], EDITORS.slice(1))).toBe("Edit: ");
    expect(tabTitleSharedWords(EDITORS[0], [])).toBe("");
    expect(tabTitleSharedWords(EDITORS[0], ["zsh"])).toBe("");
    // Only whole words: "Edit: Ru" is not a word of both.
    expect(tabTitleSharedWords("Edit: Running web", ["Edit: Run book"])).toBe("Edit: ");
  });

  it("drops the shared Edit: and keeps the start of the connection name", () => {
    for (const title of EDITORS) {
      const name = title.slice("Edit: ".length);
      const firstWord = name.split(" ")[0];
      const { parts } = fitOf(title, width(`…${firstWord}…`) + width("Ubuntu"));
      expect(parts.dropped, title).toBe("Edit: ");
      expect(parts.elided, title).toBeUndefined();
      expect(parts.head.startsWith(firstWord), title).toBe(true);
      expect((parts.dropped ?? "") + parts.head + parts.tail).toBe(title);
    }
  });

  it("never cuts an editor tab to the name's last word, even at its floor", () => {
    const fit = fitOf("Edit: Throwaway Ubuntu", 0);
    const atFloor = fitOf("Edit: Throwaway Ubuntu", fit.floor);
    expect(atFloor.parts.head.startsWith("Thro")).toBe(true);
    expect(atFloor.parts.dropped).toBe("Edit: ");
  });

  it("shows the whole title when it fits", () => {
    const title = "Edit: Bench console";
    expect(fitOf(title, width(title)).parts).toEqual(splitTabTitle(title));
  });

  it("keeps the shared Edit: beside a tab that starts differently, then the name's start", () => {
    const title = "Edit: Throwaway Ubuntu";
    const others = [...EDITORS.filter((t) => t !== title), "zsh"];
    const { parts, floor } = fitTabTitle(title, width("Edit: Throwaway…Ubuntu"), width, others);
    expect(parts.dropped).toBeUndefined();
    expect(parts.head.startsWith("Edit: Throwaway")).toBe(true);
    expect(parts.head + parts.tail).toBe(title);
    expect(floor).toBeLessThan(width(title));
  });

  it("leaves titles that also share the next word to the end-first rule (#6410)", () => {
    const others = [5, 6, 7].map((n) => `Production database replica eu-central ${n}`);
    const title = "Production database replica eu-central 4";
    const fit = fitTabTitle(title, width("…central 4"), width, others);
    expect(fit.parts.dropped).toBeUndefined();
    expect(fit.parts.elided).toBe(true);
  });
});
