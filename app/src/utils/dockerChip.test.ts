import { describe, it, expect } from "vitest";
import { dockerChip } from "./dockerChip";
import type { ConnectionConfig } from "@/types/terminal";

describe("dockerChip (#10267)", () => {
  it("names the runtime and the container it attaches to", () => {
    const chip = dockerChip(
      {
        type: "docker",
        config: {
          containerMode: "existing",
          existingContainer: "shop-web-1",
          shell: "bash",
          user: "root",
          workingDirectory: "/srv/app",
        },
      },
      "terminal"
    );
    expect(chip).toEqual({
      label: "Docker: shop-web-1",
      tooltip: [
        "Docker container: shop-web-1",
        "Shell: bash",
        "User: root",
        "Starts in /srv/app",
      ].join("\n"),
    });
  });

  it("says Podman for a Podman connection", () => {
    const chip = dockerChip(
      {
        type: "docker",
        config: { runtime: "podman", containerMode: "existing", existingContainer: "api" },
      },
      "terminal"
    );
    expect(chip).toEqual({ label: "Podman: api", tooltip: "Podman container: api" });
  });

  it("names a Compose service as project/service", () => {
    const chip = dockerChip(
      { type: "docker", config: { containerMode: "compose", composeService: "shop/web" } },
      "terminal"
    );
    expect(chip).toEqual({
      label: "Docker: shop/web",
      tooltip: "Docker Compose service: shop/web",
    });
  });

  it("names the image a new container starts from", () => {
    const chip = dockerChip({ type: "docker", config: { image: "ubuntu:24.04" } }, "terminal");
    expect(chip).toEqual({
      label: "Docker: ubuntu:24.04",
      tooltip: "Docker image: ubuntu:24.04 (new container)",
    });
  });

  it("reads the runtime alone when the config names no target", () => {
    const chip = dockerChip({ type: "docker", config: { runtime: "auto" } }, "terminal");
    expect(chip).toEqual({ label: "Docker", tooltip: "Docker" });
  });

  it("matches the connect card's words for the same config (#8755)", () => {
    const chip = dockerChip(
      {
        type: "docker",
        config: { runtime: " podman ", containerMode: "compose", composeService: " shop/db " },
      },
      "terminal"
    );
    expect(chip?.label).toBe("Podman: shop/db");
  });

  it("names the agent an agent-hosted container runs on", () => {
    const config: ConnectionConfig = {
      type: "remote-session",
      config: {
        agentId: "agent-1",
        sessionType: "docker",
        containerMode: "existing",
        existingContainer: "db",
      },
    };
    expect(dockerChip(config, "terminal", "Lab box")).toEqual({
      label: "Docker: db",
      tooltip: "Docker container: db\nOn agent: Lab box",
    });
  });

  it("is hidden for non-terminal tabs and other connections", () => {
    expect(dockerChip({ type: "docker", config: { image: "alpine" } }, "settings")).toBeNull();
    expect(dockerChip({ type: "local", config: { shell: "zsh" } }, "terminal")).toBeNull();
    expect(
      dockerChip({ type: "remote-session", config: { sessionType: "shell" } }, "terminal")
    ).toBeNull();
    expect(dockerChip(undefined, "terminal")).toBeNull();
  });
});
