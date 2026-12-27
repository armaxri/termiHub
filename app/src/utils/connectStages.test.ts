import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import {
  buildStages,
  connectTargetOf,
  connectOverlayIdentity,
  connectTypeLabel,
  showsRestingStepper,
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

  it("shows a resting stepper only for two or more steps with a known stop (#9663)", () => {
    // A single "Start session" step adds nothing to the failure heading.
    for (const type of ["local", "wsl", "my-plugin"]) {
      expect(showsRestingStepper(stepsFor(type), undefined)).toBe(false);
      expect(showsRestingStepper(stepsFor(type), "start")).toBe(false);
    }
    expect(showsRestingStepper(stepsFor("docker"), undefined)).toBe(false);
    expect(showsRestingStepper(stepsFor("docker"), "start")).toBe(false);
    // Multi-step types with a known stage still mark it.
    expect(showsRestingStepper(stepsFor("ssh"), "authenticate")).toBe(true);
    expect(showsRestingStepper(stepsFor("telnet"), "connect")).toBe(true);
    expect(showsRestingStepper(stepsFor("serial"), "openPort")).toBe(true);
    expect(showsRestingStepper(stepsFor("local", true), "start")).toBe(true);
    expect(showsRestingStepper(stepsFor("docker", false, "pullImage"), "pullImage")).toBe(true);
    // An unknown stage on a multi-step type shows none.
    expect(showsRestingStepper(stepsFor("ssh"), undefined)).toBe(false);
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

/** Every `.rs` file under `dir`. */
function rustFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return rustFiles(path);
    return name.endsWith(".rs") ? [path] : [];
  });
}

/**
 * The backends' `type_id` → `display_name` pairs where both are literals:
 * the names the editor's type picker shows.
 */
function backendDisplayNames(): Map<string, string> {
  const backends = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../crates/core/src/backends"
  );
  const pair =
    /fn type_id\(&self\) -> &str \{\s*"([^"]+)"\s*\}\s*fn display_name\(&self\) -> &str \{\s*"([^"]+)"/g;
  const names = new Map<string, string>();
  for (const file of rustFiles(backends)) {
    for (const m of readFileSync(file, "utf8").matchAll(pair)) names.set(m[1], m[2]);
  }
  return names;
}

describe("one name per connection type (#8755)", () => {
  it("names each type as its backend does", () => {
    const names = backendDisplayNames();
    // The parse still finds the terminal types.
    for (const type of ["ssh", "telnet", "serial", "local", "docker"]) {
      expect(names.has(type), `no display_name found for ${type}`).toBe(true);
    }
    for (const [type, name] of names) {
      if (type.startsWith("mock")) continue;
      expect(connectTypeLabel(type), type).toBe(name);
    }
    expect(connectTypeLabel("serial")).toBe("Serial port");
    expect(connectTypeLabel("wsl")).toBe("WSL");
  });

  it("names the runtime a Docker connection runs on", () => {
    expect(connectTypeLabel("docker", "podman")).toBe("Podman");
    expect(connectTypeLabel("docker", "docker")).toBe("Docker");
    // Auto (and no setting) keeps the type's own name.
    expect(connectTypeLabel("docker", "auto")).toBe("Docker");
    expect(connectTypeLabel("docker")).toBe("Docker");
    // Only a Docker connection has a runtime.
    expect(connectTypeLabel("ssh", "podman")).toBe("SSH");
  });
});

describe("connectTargetOf for shells and containers (#8755)", () => {
  it("names the container a Docker connection runs in", () => {
    expect(
      connectTargetOf("docker", { containerMode: "existing", existingContainer: "web" })
    ).toEqual({ target: "web", details: [] });
    expect(
      connectTargetOf("docker", { containerMode: "compose", composeService: "shop/db" })
    ).toEqual({ target: "shop/db", details: [] });
    expect(connectTargetOf("docker", { containerMode: "new", image: "ubuntu:22.04" })).toEqual({
      target: "ubuntu:22.04",
      details: [],
    });
    // No mode is a new container from the image.
    expect(connectTargetOf("docker", { image: "alpine" })).toEqual({
      target: "alpine",
      details: [],
    });
    // The mode's own field, not another mode's leftover.
    expect(connectTargetOf("docker", { containerMode: "existing", image: "alpine" })).toEqual({
      details: [],
    });
  });

  it("names a WSL connection's distribution", () => {
    expect(connectTargetOf("wsl", { distribution: "Ubuntu-22.04" })).toEqual({
      target: "Ubuntu-22.04",
      details: [],
    });
    expect(connectTargetOf("wsl", { distribution: "  " })).toEqual({ details: [] });
  });

  it("names a local connection's shell as the tab does", () => {
    expect(connectTargetOf("local", { shellType: "zsh" })).toEqual({
      target: "Zsh",
      details: [],
    });
    expect(connectTargetOf("local", { shell: "pwsh" })).toEqual({
      target: "PowerShell 7",
      details: [],
    });
    expect(
      connectTargetOf("local", { shell: "custom", customShellPath: "/opt/homebrew/bin/fish" })
    ).toEqual({ target: "Fish", details: [] });
    // The default shell: the tab title names it.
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

  it("names a Compose service only in Compose mode (#9503)", () => {
    const service = (config: Record<string, unknown>) =>
      connectOverlayIdentity({ type: "docker", config }).composeService;
    expect(service({ containerMode: "compose", composeService: " shop/web " })).toBe("shop/web");
    expect(service({ containerMode: "compose", composeService: "" })).toBeUndefined();
    expect(service({ containerMode: "existing", composeService: "shop/web" })).toBeUndefined();
    expect(
      connectOverlayIdentity({
        type: "remote-session",
        config: { sessionType: "docker", containerMode: "compose", composeService: "shop/web" },
      }).composeService
    ).toBe("shop/web");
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

  it("names a WSL or Docker shell's user (#9507)", () => {
    const user = (type: string, config: Record<string, unknown>) =>
      connectOverlayIdentity({ type, config }).shellUser;
    expect(user("wsl", { distribution: "Ubuntu", user: " root " })).toBe("root");
    expect(user("docker", { image: "node", user: "1000:1000" })).toBe("1000:1000");
    expect(user("docker", { image: "node", user: "" })).toBeUndefined();
    expect(user("ssh", { user: "root" })).toBeUndefined();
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
