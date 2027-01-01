/**
 * The built-in SSH connection type as the backend sends it, read from the
 * generated fixture (`tests/visual/harness/builtinConnectionTypes.json`,
 * written by `cargo test -p termihub --lib ipc_wire_fixtures` and kept fresh
 * by CI). Tests that need the real SSH sign-in fields, such as the remote
 * agent's editor built from them (#10055), use it instead of a hand-typed copy.
 */
import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import type { ConnectionTypeInfo } from "@/types/connection";
import type { SettingsSchema } from "@/types/schema";

const BUILTIN_TYPES: ConnectionTypeInfo[] = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../tests/visual/harness/builtinConnectionTypes.json"
    ),
    "utf8"
  )
);

/** The built-in `ssh` connection type. A fresh copy on every call. */
export function builtinSshType(): ConnectionTypeInfo {
  const type = BUILTIN_TYPES.find((t) => t.typeId === "ssh");
  if (!type) throw new Error("no built-in ssh type in the fixture");
  return structuredClone(type);
}

/** The built-in SSH type's settings schema. A fresh copy on every call. */
export function builtinSshSchema(): SettingsSchema {
  return builtinSshType().schema;
}
