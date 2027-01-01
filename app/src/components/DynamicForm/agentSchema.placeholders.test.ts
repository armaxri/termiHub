import { describe, expect, it } from "vitest";
import { builtinSshSchema } from "@/test/builtinSshType";
import { agentSchemaFrom } from "./agentSchema";

/** The agent editor's schema: the real SSH sign-in plus the agent's groups (#10055). */
const AGENT_SCHEMA = agentSchemaFrom(builtinSshSchema());

/**
 * The agent editor follows the same placeholder rule as every backend schema
 * (#9103, `crates/core/src/connection/placeholder.rs`): a placeholder never
 * reads as a value, so it is `e.g. …`, `Default (…)` or `Blank: …`.
 */
describe("AGENT_SCHEMA placeholders", () => {
  const fields = AGENT_SCHEMA.groups.flatMap((g) => g.fields);

  it.each(fields.filter((f) => f.placeholder !== undefined).map((f) => [f.key, f.placeholder]))(
    "%s placeholder %s is not a bare value",
    (_key, placeholder) => {
      expect(placeholder).toMatch(/^(e\.g\. \S|Default \(.+\)$|Blank: \S)/);
    }
  );

  it("never suggests a username that reads as filled in", () => {
    const username = fields.find((f) => f.key === "username");
    expect(username?.placeholder).toMatch(/^e\.g\. /);
  });
});
