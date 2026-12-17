import { describe, expect, it } from "vitest";
import { deriveConnectionName, uniqueName } from "./derivedName";

describe("deriveConnectionName (#6646)", () => {
  it("names SSH, Telnet, FTP and agent connections user@host, or host", () => {
    expect(deriveConnectionName("ssh", { host: "build.example.com", username: "ops" }, "SSH")).toBe(
      "ops@build.example.com"
    );
    expect(deriveConnectionName("ssh", { host: " db ", username: "" }, "SSH")).toBe("db");
    expect(deriveConnectionName("telnet", { host: "switch-1" }, "Telnet")).toBe("switch-1");
    expect(deriveConnectionName("ftp", { host: "files", username: "me" }, "FTP")).toBe("me@files");
    expect(deriveConnectionName("remote", { host: "pi", username: "pi" }, "Remote agent")).toBe(
      "pi@pi"
    );
  });

  it("names RDP and VNC connections by host", () => {
    expect(deriveConnectionName("rdp", { host: "desk", username: "me" }, "RDP")).toBe("desk");
    expect(deriveConnectionName("vnc", { host: "kiosk", port: 5901 }, "VNC")).toBe("kiosk");
  });

  it("names a serial connection by its port", () => {
    expect(deriveConnectionName("serial", { port: "/dev/ttyUSB0" }, "Serial")).toBe("/dev/ttyUSB0");
  });

  it("names a Docker connection by the target its container mode uses", () => {
    expect(
      deriveConnectionName("docker", { containerMode: "new", image: "ubuntu:24.04" }, "Docker")
    ).toBe("ubuntu:24.04");
    expect(
      deriveConnectionName(
        "docker",
        { containerMode: "existing", existingContainer: "web-1", image: "ubuntu" },
        "Docker"
      )
    ).toBe("web-1");
    expect(
      deriveConnectionName("docker", { containerMode: "compose", composeService: "shop/web" }, "D")
    ).toBe("shop/web");
    expect(deriveConnectionName("docker", { image: "alpine" }, "Docker")).toBe("alpine");
  });

  it("names a WSL connection by its distribution", () => {
    expect(deriveConnectionName("wsl", { distribution: "Ubuntu" }, "WSL")).toBe("Ubuntu");
  });

  it("names a local shell like its tab and status bar (#8045)", () => {
    expect(deriveConnectionName("local", { shell: "zsh" }, "Local shell")).toBe("Zsh");
    expect(deriveConnectionName("local", { shell: "custom" }, "Local shell")).toBe("Local shell");
    expect(
      deriveConnectionName(
        "local",
        { shell: "custom", customShellPath: "C:\\tools\\nu.exe" },
        "Local shell"
      )
    ).toBe("Nushell");
  });

  it("falls back to the type's name with no target yet, and for plugin types", () => {
    expect(deriveConnectionName("ssh", { host: "" }, "SSH")).toBe("SSH");
    expect(deriveConnectionName("serial", {}, "Serial")).toBe("Serial");
    expect(deriveConnectionName("acme-mqtt", { host: "broker" }, "MQTT (Acme)")).toBe(
      "MQTT (Acme)"
    );
    expect(deriveConnectionName("acme-mqtt", {}, "")).toBe("acme-mqtt");
  });
});

describe("uniqueName (#6646)", () => {
  it("keeps a free name and numbers a taken one", () => {
    expect(uniqueName("db", new Set())).toBe("db");
    expect(uniqueName("DB", new Set(["db"]))).toBe("DB 2");
    expect(uniqueName("db", new Set(["db", "db 2"]))).toBe("db 3");
  });
});
