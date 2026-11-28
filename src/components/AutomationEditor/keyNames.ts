/**
 * The keys that have no letter, by name, and what a terminal receives for each
 * (as an xterm sends them). One table for the Special keys palette that inserts
 * them and the key chips that name them in a step (#6212).
 */

/** A key that has no letter: its name and what a terminal receives for it. */
export interface NamedKey {
  name: string;
  data: string;
}

/** The keys in groups. */
export const KEY_GROUPS: readonly { title: string; keys: readonly NamedKey[] }[] = [
  {
    title: "Editing",
    keys: [
      { name: "Enter", data: "\r" },
      { name: "Tab", data: "\t" },
      { name: "Esc", data: "\x1b" },
      { name: "Backspace", data: "\x7f" },
      { name: "Delete", data: "\x1b[3~" },
      { name: "Insert", data: "\x1b[2~" },
    ],
  },
  {
    title: "Moving",
    keys: [
      { name: "↑", data: "\x1b[A" },
      { name: "↓", data: "\x1b[B" },
      { name: "←", data: "\x1b[D" },
      { name: "→", data: "\x1b[C" },
      { name: "Home", data: "\x1b[H" },
      { name: "End", data: "\x1b[F" },
      { name: "Page up", data: "\x1b[5~" },
      { name: "Page down", data: "\x1b[6~" },
    ],
  },
  {
    title: "Function keys",
    keys: [
      "\x1bOP",
      "\x1bOQ",
      "\x1bOR",
      "\x1bOS",
      "\x1b[15~",
      "\x1b[17~",
      "\x1b[18~",
      "\x1b[19~",
      "\x1b[20~",
      "\x1b[21~",
      "\x1b[23~",
      "\x1b[24~",
    ].map((data, i) => ({ name: `F${i + 1}`, data })),
  },
  {
    title: "With Ctrl",
    keys: ["A", "C", "D", "E", "K", "L", "R", "U", "W", "X", "Z"].map((letter) => ({
      name: `Ctrl+${letter}`,
      data: String.fromCharCode(letter.charCodeAt(0) - 64),
    })),
  },
];

/** Spoken names of the keys shown as arrows. */
export const SPOKEN: Readonly<Record<string, string>> = {
  "↑": "Arrow up",
  "↓": "Arrow down",
  "←": "Arrow left",
  "→": "Arrow right",
};
