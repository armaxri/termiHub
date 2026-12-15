import { describe, it, expect } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  brokenMarkdownLinks,
  checkRepo,
  globToRegExp,
  relativeLinks,
  staleChangeRules,
  staleWorkflowFilters,
  staleWorkflowPathInputs,
  workflowPathFilters,
  workflowPathInputs,
} from "./check-path-refs.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const TRACKED = [
  "README.md",
  "docs/a.md",
  "docs/guide/b.md",
  "crates/core/src/lib.rs",
  "crates/core/Cargo.toml",
  ".github/workflows/ci.yml",
];

describe("globToRegExp", () => {
  it("matches `**` across folders and `*` within one", () => {
    expect(globToRegExp("crates/core/**").test("crates/core/src/lib.rs")).toBe(true);
    expect(globToRegExp("crates/core/*").test("crates/core/src/lib.rs")).toBe(false);
    expect(globToRegExp("crates/core/*.toml").test("crates/core/Cargo.toml")).toBe(true);
    expect(globToRegExp("**/*.rs").test("lib.rs")).toBe(true);
    expect(globToRegExp("**/*.rs").test("crates/core/src/lib.rs")).toBe(true);
    expect(globToRegExp("crates/core/src/li?.rs").test("crates/core/src/lib.rs")).toBe(true);
    expect(globToRegExp("crates/core/src/l[ia]b.rs").test("crates/core/src/lib.rs")).toBe(true);
  });

  it("treats dots and other regex characters literally", () => {
    expect(globToRegExp("Cargo.toml").test("CargoXtoml")).toBe(false);
  });
});

describe("workflow path filters", () => {
  const workflow = `
on:
  pull_request:
    paths:
      - 'crates/core/**'
      - '!core/old/**'
  push:
    paths-ignore:
      - 'docs/**'
  workflow_dispatch:
`;

  it("collects paths and paths-ignore per event", () => {
    expect(workflowPathFilters(workflow)).toEqual([
      { event: "push", key: "paths-ignore", pattern: "docs/**" },
      { event: "pull_request", key: "paths", pattern: "crates/core/**" },
      { event: "pull_request", key: "paths", pattern: "!core/old/**" },
    ]);
  });

  it("returns nothing for a workflow without filters", () => {
    expect(workflowPathFilters("on: workflow_dispatch\n")).toEqual([]);
    expect(workflowPathFilters("on: [push]\n")).toEqual([]);
  });

  it("reports a pattern (also a negated one) that matches no tracked file", () => {
    expect(staleWorkflowFilters({ "ci.yml": workflow }, TRACKED, {})).toEqual([
      "ci.yml: on.pull_request.paths '!core/old/**' matches no tracked file",
    ]);
  });

  it("skips allowlisted patterns", () => {
    expect(staleWorkflowFilters({ "ci.yml": workflow }, TRACKED, { "core/old/**": "x" })).toEqual(
      []
    );
  });
});

describe("staleChangeRules", () => {
  it("matches *_NAMES rules by base name in any folder", () => {
    const rules = { DEP_FILE_NAMES: ["Cargo.toml", "lib.rs", "deny.toml"] };
    expect(staleChangeRules(rules, TRACKED, {})).toEqual([
      "scripts/internal/ci-changes.mjs: DEP_FILE_NAMES 'deny.toml' matches no tracked file",
    ]);
  });

  it("reports roots with no tracked file under them and untracked files", () => {
    const rules = {
      ROOTS: ["crates/core/", "gone/"],
      FILES: ["crates/core/Cargo.toml", "Cross.toml"],
    };
    expect(staleChangeRules(rules, TRACKED, {})).toEqual([
      "scripts/internal/ci-changes.mjs: ROOTS 'gone/' matches no tracked file",
      "scripts/internal/ci-changes.mjs: FILES 'Cross.toml' matches no tracked file",
    ]);
  });
});

describe("relativeLinks", () => {
  it("extracts inline links, images and reference definitions", () => {
    const md = [
      "See [a](docs/a.md#top), ![img](img.png 'title') and [b](<docs/guide/b.md>).",
      "[ref]: docs/a.md",
      "[\\[spec\\]: text][spec]",
    ].join("\n");
    expect(relativeLinks(md).map((l) => l.target)).toEqual([
      "docs/a.md",
      "img.png",
      "docs/guide/b.md",
      "docs/a.md",
    ]);
  });

  it("skips URLs, anchors, code spans, fences and comments", () => {
    const md = [
      "[x](https://example.com) [m](mailto:a@b) [h](#here) `[c](nope.md)`",
      "```md",
      "[f](nope.md)",
      "```",
      "<!-- [c](nope.md) -->",
    ].join("\n");
    expect(relativeLinks(md)).toEqual([]);
  });

  it("decodes percent-escapes", () => {
    expect(relativeLinks("[s](my%20file.md)").map((l) => l.target)).toEqual(["my file.md"]);
  });
});

describe("brokenMarkdownLinks", () => {
  it("resolves links relative to the doc, folders and root-absolute links", () => {
    const docs = {
      "docs/guide/b.md": "[a](../a.md) [dir](../guide/) [root](/crates/core/src/lib.rs) [up](..)",
    };
    expect(brokenMarkdownLinks(docs, TRACKED)).toEqual([]);
  });

  it("reports a missing target and a target outside the repository", () => {
    const docs = { "docs/a.md": "[x](gone.md)\n[y](../../outside.md)" };
    expect(brokenMarkdownLinks(docs, TRACKED)).toEqual([
      "docs/a.md:1: link 'gone.md' does not exist",
      "docs/a.md:2: link '../../outside.md' points outside the repository",
    ]);
  });

  it("skips the changelog and change fragments", () => {
    const docs = { "CHANGELOG.md": "[x](gone.md)", "docs/changes/1-x.md": "[x](gone.md)" };
    expect(brokenMarkdownLinks(docs, TRACKED)).toEqual([]);
  });
});

describe("workflow step path inputs (#7649)", () => {
  const workflow = `
defaults:
  run:
    working-directory: crates/core
jobs:
  sidecar:
    defaults:
      run:
        working-directory: rdp-sidecar
    steps:
      - uses: actions/checkout@abc # v6
        with:
          sparse-checkout: |
            docs
            src-tauri
            crates/core/*.toml
      - uses: Swatinem/rust-cache@abc # v2
        with:
          workspaces: |
            . -> target
            rdp-sidecar -> target
      - run: cargo build --manifest-path crates/core/Cargo.toml
        working-directory: .
      - run: cargo build --manifest-path Cargo.toml
        working-directory: \${{ matrix.dir }}
      - run: cargo build --manifest-path=crates\\core\\Cargo.toml
  other:
    steps:
      - run: cargo test --manifest-path "$DIR/Cargo.toml"
      - working-directory: crates/gone
        run: echo hi
`;

  it("collects working-directory, sparse-checkout, rust-cache workspaces and --manifest-path", () => {
    expect(workflowPathInputs(workflow)).toEqual([
      {
        key: "defaults.run.working-directory",
        value: "crates/core",
        path: "crates/core",
        kind: "dir",
      },
      {
        key: "defaults.run.working-directory",
        value: "rdp-sidecar",
        path: "rdp-sidecar",
        kind: "dir",
      },
      { key: "sparse-checkout", value: "docs", path: "docs", kind: "any" },
      { key: "sparse-checkout", value: "src-tauri", path: "src-tauri", kind: "any" },
      {
        key: "sparse-checkout",
        value: "crates/core/*.toml",
        path: "crates/core/*.toml",
        kind: "glob",
      },
      { key: "rust-cache workspaces", value: ".", path: "", kind: "dir" },
      { key: "rust-cache workspaces", value: "rdp-sidecar", path: "rdp-sidecar", kind: "dir" },
      { key: "working-directory", value: ".", path: "", kind: "dir" },
      {
        key: "--manifest-path",
        value: "crates/core/Cargo.toml",
        path: "crates/core/Cargo.toml",
        kind: "file",
      },
      {
        key: "--manifest-path",
        value: "crates\\core\\Cargo.toml",
        path: "rdp-sidecar/crates/core/Cargo.toml",
        kind: "file",
      },
      { key: "working-directory", value: "crates/gone", path: "crates/gone", kind: "dir" },
    ]);
  });

  it("reports the bare directory names that no longer exist", () => {
    expect(staleWorkflowPathInputs({ "ci.yml": workflow }, TRACKED)).toEqual([
      "ci.yml: defaults.run.working-directory 'rdp-sidecar' names no tracked folder ('rdp-sidecar')",
      "ci.yml: sparse-checkout 'src-tauri' names nothing tracked ('src-tauri')",
      "ci.yml: rust-cache workspaces 'rdp-sidecar' names no tracked folder ('rdp-sidecar')",
      "ci.yml: --manifest-path 'crates\\core\\Cargo.toml' names nothing tracked " +
        "('rdp-sidecar/crates/core/Cargo.toml')",
      "ci.yml: working-directory 'crates/gone' names no tracked folder ('crates/gone')",
    ]);
  });

  it("checks composite action steps and accepts a file, folder or glob that exists", () => {
    const action = `
runs:
  using: composite
  steps:
    - uses: actions/checkout@abc
      with:
        sparse-checkout: |
          README.md
          crates/core
          docs/**/*.md
    - run: cargo check --manifest-path crates/core/Cargo.toml
      shell: bash
      working-directory: ./
`;
    expect(staleWorkflowPathInputs({ "action.yml": action }, TRACKED)).toEqual([]);
    expect(
      staleWorkflowPathInputs({ "action.yml": action.replace("crates/core\n", "core\n") }, TRACKED)
    ).toEqual(["action.yml: sparse-checkout 'core' names nothing tracked ('core')"]);
  });

  it("requires a --manifest-path to name a tracked file, not a folder", () => {
    const wf = "jobs:\n  a:\n    steps:\n      - run: cargo b --manifest-path crates/core\n";
    expect(staleWorkflowPathInputs({ "w.yml": wf }, TRACKED)).toEqual([
      "w.yml: --manifest-path 'crates/core' names nothing tracked ('crates/core')",
    ]);
  });
});

describe("the real repository", () => {
  it("has no stale workflow filters, step path inputs, change rules or Markdown links", () => {
    expect(checkRepo(REPO_ROOT)).toEqual([]);
  });
});
