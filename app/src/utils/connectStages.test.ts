import { describe, it, expect } from "vitest";
import {
  buildStages,
  connectTargetOf,
  connectOverlayIdentity,
  connectTypeLabel,
  stepsFor,
  tabIdFromConnectId,
} from "./connectStages";

describe("connectStages", () => {
  it("gives each connection type its steps", () => {
    expect(stepsFor("ssh")).toEqual(["resolve", "connect", "hostKey", "authenticate", "shell"]);
    expect(stepsFor("telnet")).toEqual(["resolve", "connect", "session"]);
    expect(stepsFor("serial")).toEqual(["openPort", "session"]);
    expect(stepsFor("local")).toEqual(["start"]);
    expect(stepsFor("ssh", true)).toEqual(["agent", "start"]);
  });

  it("shows a Docker image pull as its own step only when it runs (#6994)", () => {
    // A cached image or an existing container reports nothing: one step.
    expect(stepsFor("docker")).toEqual(["start"]);
    expect(stepsFor("docker", false, undefined)).toEqual(["start"]);
    // A pull adds the step; the session stage after it keeps it on screen.
    expect(stepsFor("docker", false, "pullImage")).toEqual(["pullImage", "session"]);
    const pulling = buildStages(stepsFor("docker", false, "pullImage"), "pullImage");
    expect(pulling.map((s) => [s.label, s.state])).toEqual([
      ["Pull image", "active"],
      ["Session", "pending"],
    ]);
    const started = buildStages(stepsFor("docker", false, "session"), "session");
    expect(started.map((s) => s.state)).toEqual(["done", "active"]);
    // Other types ignore the reported stage.
    expect(stepsFor("local", false, "pullImage")).toEqual(["start"]);
  });

  it("marks steps before the current one done and later ones pending", () => {
    const stages = buildStages(stepsFor("ssh"), "authenticate");
    expect(stages.map((s) => s.state)).toEqual(["done", "done", "done", "active", "pending"]);
    expect(stages[2].label).toBe("Host key");
  });

  it("marks the current step failed on failure, and starts at the first step", () => {
    expect(buildStages(stepsFor("telnet"), "connect", true).map((s) => s.state)).toEqual([
      "done",
      "failed",
      "pending",
    ]);
    expect(buildStages(stepsFor("telnet"), undefined).map((s) => s.state)).toEqual([
      "active",
      "pending",
      "pending",
    ]);
  });

  it("parses the tab id from a connect id", () => {
    expect(tabIdFromConnectId("tab-1:0")).toBe("tab-1");
    expect(tabIdFromConnectId("a:b:3")).toBe("a:b");
    expect(tabIdFromConnectId("nocolon")).toBeNull();
  });

  it("labels types and reads targets from the config", () => {
    expect(connectTypeLabel("telnet")).toBe("Telnet");
    expect(connectTypeLabel("ftp")).toBe("FTP");
    expect(connectTypeLabel("kube-exec")).toBe("Kube-exec");
    expect(connectTargetOf("telnet", { host: "192.168.0.42", port: 23 })).toEqual({
      target: "192.168.0.42",
      details: ["port 23"],
    });
    expect(
      connectTargetOf("ssh", { host: "db", port: "22", proxyJump: [{ host: "bastion" }] })
    ).toEqual({ target: "db", details: ["port 22", "via bastion"] });
    expect(connectTargetOf("serial", { port: "/dev/ttyUSB0", baudRate: 115200 })).toEqual({
      target: "/dev/ttyUSB0",
      details: ["115200 baud"],
    });
    expect(connectTargetOf("local", {})).toEqual({ details: [] });
  });
});

describe("connectOverlayIdentity", () => {
  it("unwraps an agent session's inner type", () => {
    expect(
      connectOverlayIdentity({
        type: "remote-session",
        config: { agentId: "a", sessionType: "ssh", host: "db" },
      })
    ).toEqual({ sessionType: "ssh", viaAgent: true, agentId: "a", target: "db", details: [] });
    expect(connectOverlayIdentity({ type: "local", config: {} })).toEqual({
      sessionType: "local",
      viaAgent: false,
      details: [],
    });
  });

  it("carries a serial connection's port, direct or agent-hosted (#6932, #6956)", () => {
    expect(
      connectOverlayIdentity({ type: "serial", config: { port: "/dev/ttyUSB0" } }).serialPort
    ).toBe("/dev/ttyUSB0");
    expect(connectOverlayIdentity({ type: "serial", config: { port: " " } }).serialPort).toBe(
      undefined
    );
    const direct = connectOverlayIdentity({ type: "serial", config: { port: "COM3" } });
    expect(direct.serialAgentId).toBeUndefined();
    const fromDefinition = connectOverlayIdentity({
      type: "remote-session",
      config: { agentId: "a", sessionType: "serial", port: "/dev/ttyUSB0" },
    });
    expect(fromDefinition.serialPort).toBe("/dev/ttyUSB0");
    expect(fromDefinition.serialAgentId).toBe("a");
    // An ad-hoc agent session names its port `serialPort`.
    expect(
      connectOverlayIdentity({
        type: "remote-session",
        config: { agentId: "a", sessionType: "serial", serialPort: "/dev/ttyACM0" },
      }).serialPort
    ).toBe("/dev/ttyACM0");
    const shell = connectOverlayIdentity({
      type: "remote-session",
      config: { agentId: "a", sessionType: "shell", port: "/dev/ttyUSB0" },
    });
    expect(shell.serialPort).toBeUndefined();
    expect(shell.serialAgentId).toBeUndefined();
  });

  it("names an attached Docker container, but not a Compose service or image (#6631)", () => {
    const docker = (config: Record<string, unknown>) =>
      connectOverlayIdentity({ type: "docker", config }).containerName;
    expect(docker({ containerMode: "existing", existingContainer: " web " })).toBe("web");
    expect(docker({ containerMode: "existing", existingContainer: "" })).toBeUndefined();
    expect(docker({ containerMode: "compose", existingContainer: "web" })).toBeUndefined();
    expect(docker({ containerMode: "new", image: "ubuntu" })).toBeUndefined();
  });

  it("carries a Docker connection's runtime, detect by default (#6993)", () => {
    const runtimeOf = (type: string, config: Record<string, unknown>) =>
      connectOverlayIdentity({ type, config }).containerRuntime;
    expect(runtimeOf("docker", { runtime: "podman" })).toBe("podman");
    expect(runtimeOf("docker", {})).toBe("auto");
    expect(
      connectOverlayIdentity({
        type: "remote-session",
        config: { agentId: "a", sessionType: "docker", runtime: "docker" },
      }).containerRuntime
    ).toBe("docker");
    expect(runtimeOf("ssh", { runtime: "podman" })).toBeUndefined();
  });

  it("names a local connection's shell program, custom path first (#6749)", () => {
    const local = (config: Record<string, unknown>) =>
      connectOverlayIdentity({ type: "local", config }).shellProgram;
    expect(local({ shell: "zsh" })).toBe("zsh");
    expect(local({ shell: "custom", customShellPath: " /opt/foo/mysh " })).toBe("/opt/foo/mysh");
    expect(local({ shell: "custom", customShellPath: "" })).toBeUndefined();
    expect(local({ shellType: "bash" })).toBe("bash");
    expect(local({})).toBeUndefined();
    expect(
      connectOverlayIdentity({ type: "ssh", config: { shell: "zsh" } }).shellProgram
    ).toBeUndefined();
  });

  it("names a WSL connection's distribution (#6991)", () => {
    const wsl = (config: Record<string, unknown>) =>
      connectOverlayIdentity({ type: "wsl", config }).distribution;
    expect(wsl({ distribution: " Ubuntu-22.04 " })).toBe("Ubuntu-22.04");
    expect(wsl({ distribution: "" })).toBeUndefined();
    expect(wsl({})).toBeUndefined();
    expect(
      connectOverlayIdentity({ type: "ssh", config: { distribution: "x" } }).distribution
    ).toBeUndefined();
  });
});
