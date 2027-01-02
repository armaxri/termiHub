/** The plain words for bare-word choices (#6036). */
import { describe, expect, it } from "vitest";
import {
  CHOICE_VALUES,
  agentBinarySourceSummary,
  agentBinarySourceTrust,
  choiceHelp,
  schemaChoiceTopic,
  type ChoiceTopic,
} from "./choiceHelp";

const TOPICS = Object.keys(CHOICE_VALUES) as ChoiceTopic[];

describe("choiceHelp", () => {
  it.each(TOPICS.flatMap((topic) => CHOICE_VALUES[topic].map((value) => [topic, value])))(
    "explains %s %s: a summary and three sentences",
    (topic, value) => {
      const help = choiceHelp(topic as ChoiceTopic, value)!;
      expect(help.summary.length).toBeGreaterThan(5);
      expect(help.summary).not.toMatch(/\.$/);
      expect(help.lines).toHaveLength(3);
      for (const line of help.lines) expect(line).toMatch(/^(termiHub|[A-Z]).+\.$/);
    }
  );

  it("says something different for each value of a choice", () => {
    for (const topic of TOPICS) {
      const summaries = CHOICE_VALUES[topic].map((v) => choiceHelp(topic, v)!.summary);
      expect(new Set(summaries).size).toBe(summaries.length);
    }
  });

  it("knows nothing of a value a newer backend offers", () => {
    expect(choiceHelp("parity", "mark")).toBeUndefined();
  });

  it("explains a schema field by its key, and only the ones it knows", () => {
    expect(schemaChoiceTopic("parity")).toBe("parity");
    expect(schemaChoiceTopic("flowControl")).toBe("flowControl");
    expect(schemaChoiceTopic("preferredEncoding")).toBe("preferredEncoding");
    expect(schemaChoiceTopic("securityMode")).toBe("securityMode");
    // The remote desktop's Display choices (#9448).
    expect(schemaChoiceTopic("scaleMode")).toBe("scaleMode");
    expect(schemaChoiceTopic("resolutionMode")).toBe("resolutionMode");
    expect(schemaChoiceTopic("monitors")).toBe("monitors");
    expect(schemaChoiceTopic("jumpHostSource")).toBeUndefined();
    expect(schemaChoiceTopic("authMethod")).toBeUndefined();
  });

  it("explains the SSH sign-in method by its options (#7899)", () => {
    const ssh = ["key", "password", "agent", "keyboard-interactive"];
    expect(schemaChoiceTopic("authMethod", ssh)).toBe("sshAuthMethod");
    expect(schemaChoiceTopic("authMethod", ["password", "key", "agent"])).toBe("sshAuthMethod");
    // Telnet's Login choice shares the key but not the meaning.
    expect(schemaChoiceTopic("authMethod", ["none", "password"])).toBeUndefined();
    expect(schemaChoiceTopic("parity", ["none", "odd"])).toBe("parity");
  });

  it("tells SSH key from SSH agent (#7899)", () => {
    expect(choiceHelp("sshAuthMethod", "key")!.summary).toBe(
      "A private key file on this computer; the usual choice"
    );
    expect(choiceHelp("sshAuthMethod", "agent")!.summary).toBe(
      "Keys already loaded in your running ssh-agent (ssh-add)"
    );
    expect(choiceHelp("sshAuthMethod", "keyboard-interactive")!.summary).toContain("one-time code");
  });
});

describe("agent binary source trust (#7879)", () => {
  it("says each source's trust in a release build", () => {
    expect(agentBinarySourceTrust("github", null)).toBe(
      "Signed by termiHub; checked before install"
    );
    expect(agentBinarySourceTrust("branch", null)).toBe(
      "Not signed: the agent is marked Unverified"
    );
    expect(agentBinarySourceTrust("local", null)).toBe(
      "Verified only if a .sig file sits next to it; otherwise you confirm it"
    );
  });

  it("names the dev channel in a dev build, for the download only", () => {
    expect(agentBinarySourceTrust("github", "develop")).toBe(
      "Dev build (develop): checked against the dev key before install"
    );
    expect(agentBinarySourceTrust("branch", "develop")).toBe(
      agentBinarySourceTrust("branch", null)
    );
    expect(agentBinarySourceTrust("local", "main")).toBe(agentBinarySourceTrust("local", null));
  });

  it("calls the download the released agent only in a release build", () => {
    expect(agentBinarySourceSummary("github", null)).toBe(
      choiceHelp("agentBinarySource", "github")!.summary
    );
    expect(agentBinarySourceSummary("github", null)).toContain("released");
    const dev = agentBinarySourceSummary("github", "develop");
    expect(dev).not.toContain("released");
    expect(dev).toContain("develop");
    expect(dev).not.toMatch(/\.$/);
    expect(agentBinarySourceSummary("local", "develop")).toBe(
      choiceHelp("agentBinarySource", "local")!.summary
    );
  });
});
