/** Bulk edit of several connections (#7231): mixed values, what changes, what is skipped. */
import { describe, it, expect } from "vitest";
import type { JumpHostConfig, SavedConnection } from "@/types/connection";
import {
  bulkEditState,
  hasBulkChanges,
  jumpHostValue,
  planBulkEdit,
  revertBulkEdit,
  skippedSummary,
} from "./bulkEditConnections";

function ssh(
  id: string,
  settings: Record<string, unknown> = {},
  extra: Partial<SavedConnection> = {}
): SavedConnection {
  return {
    id,
    name: id,
    folderId: null,
    config: { type: "ssh", config: { host: `${id}.example`, port: 22, ...settings } },
    ...extra,
  };
}

function local(id: string, extra: Partial<SavedConnection> = {}): SavedConnection {
  return { id, name: id, folderId: null, config: { type: "local", config: {} }, ...extra };
}

const savedHop = (connectionId: string): JumpHostConfig => ({
  connectionId,
  host: "",
  port: 22,
  username: "",
  authMethod: "key",
});
const inlineHop: JumpHostConfig = {
  host: "edge",
  port: 22,
  username: "ops",
  authMethod: "agent",
};

describe("bulkEditState", () => {
  it("shows a value all connections share", () => {
    const state = bulkEditState([
      ssh("a", { username: "root", proxyJump: [savedHop("bastion")] }, { iconColor: "blue" }),
      ssh("b", { username: "root", proxyJump: [savedHop("bastion")] }, { iconColor: "blue" }),
    ]);
    expect(state.username).toEqual({ mixed: false, value: "root" });
    expect(state.jumpHost).toEqual({ mixed: false, value: "bastion" });
    expect(state.iconColor).toEqual({ mixed: false, value: "blue" });
  });

  it("marks a field whose values differ as mixed", () => {
    const state = bulkEditState([
      ssh("a", { username: "root" }, { iconColor: "red" }),
      ssh("b", { username: "deploy", proxyJump: [savedHop("bastion")] }),
    ]);
    expect(state.username).toEqual({ mixed: true });
    expect(state.jumpHost).toEqual({ mixed: true });
    expect(state.iconColor).toEqual({ mixed: true });
  });

  it("reads the username and jump host from the SSH connections only", () => {
    const state = bulkEditState([ssh("a", { username: "root" }), local("shell")]);
    expect(state.username).toEqual({ mixed: false, value: "root" });
    expect(state.jumpHost).toEqual({ mixed: false, value: "" });
  });

  it("has no username or jump host when none is SSH", () => {
    const state = bulkEditState([local("one"), local("two", { iconColor: "teal" })]);
    expect(state.username).toBeNull();
    expect(state.jumpHost).toBeNull();
    expect(state.iconColor).toEqual({ mixed: true });
  });
});

describe("jumpHostValue", () => {
  it("is empty for a direct connection, the id for a saved hop, custom otherwise", () => {
    expect(jumpHostValue(ssh("a"))).toBe("");
    expect(jumpHostValue(ssh("a", { proxyJump: [savedHop("b")] }))).toBe("b");
    expect(jumpHostValue(ssh("a", { jumpHosts: [savedHop("b")] }))).toBe("b");
    expect(jumpHostValue(ssh("a", { proxyJump: [inlineHop] }))).toMatch(/^custom:/);
    expect(jumpHostValue(ssh("a", { proxyJump: [savedHop("b"), savedHop("c")] }))).toMatch(
      /^custom:/
    );
  });
});

describe("hasBulkChanges", () => {
  it("is false until a field is changed", () => {
    expect(hasBulkChanges({})).toBe(false);
    expect(hasBulkChanges({ iconColor: "" })).toBe(true);
    expect(hasBulkChanges({ jumpHost: "" })).toBe(true);
  });
});

describe("planBulkEdit", () => {
  it("writes only the changed field and leaves the others as each has them", () => {
    const a = ssh("a", { username: "root", proxyJump: [inlineHop] }, { iconColor: "red" });
    const b = ssh("b", { username: "deploy" });
    const plan = planBulkEdit([a, b], { username: "ops" });
    expect(plan.skipped).toEqual([]);
    expect(plan.updates.map((u) => u.after)).toEqual([
      { ...a, config: { ...a.config, config: { ...a.config.config, username: "ops" } } },
      { ...b, config: { ...b.config, config: { ...b.config.config, username: "ops" } } },
    ]);
  });

  it("leaves out connections that already hold the new value", () => {
    const plan = planBulkEdit([ssh("a", { username: "ops" }), ssh("b", { username: "x" })], {
      username: "ops",
    });
    expect(plan.updates.map((u) => u.before.id)).toEqual(["b"]);
  });

  it("sets a saved jump host and drops the legacy alias", () => {
    const a = ssh("a", { jumpHosts: [inlineHop] });
    const [update] = planBulkEdit([a], { jumpHost: "bastion" }).updates;
    expect(update.after.config.config.proxyJump).toEqual([savedHop("bastion")]);
    expect(update.after.config.config).not.toHaveProperty("jumpHosts");
  });

  it("removes the jump host for a direct connection", () => {
    const [update] = planBulkEdit([ssh("a", { proxyJump: [inlineHop] })], { jumpHost: "" }).updates;
    expect(update.after.config.config).not.toHaveProperty("proxyJump");
  });

  it("never makes a connection its own jump host", () => {
    const plan = planBulkEdit([ssh("bastion"), ssh("app")], { jumpHost: "bastion" });
    expect(plan.updates.map((u) => u.before.id)).toEqual(["app"]);
    expect(plan.skipped.map((s) => [s.connection.id, s.reason])).toEqual([
      ["bastion", "own-jump-host"],
    ]);
  });

  it("sets and clears the icon color on every type", () => {
    const plan = planBulkEdit([ssh("a"), local("shell", { iconColor: "red" })], {
      iconColor: "green",
    });
    expect(plan.updates.map((u) => u.after.iconColor)).toEqual(["green", "green"]);
    const cleared = planBulkEdit([local("shell", { iconColor: "red" })], { iconColor: "" });
    expect(cleared.updates[0].after).not.toHaveProperty("iconColor");
  });

  it("skips the username and jump host on other types, still applying the icon color", () => {
    const shell = local("shell");
    const plan = planBulkEdit([ssh("a"), shell], { username: "ops", iconColor: "blue" });
    expect(plan.skipped).toEqual([{ connection: shell, reason: "no-ssh-fields" }]);
    const after = plan.updates.find((u) => u.before.id === "shell")!.after;
    expect(after).toEqual({ ...shell, iconColor: "blue" });
  });

  it("does not skip other types when only the icon color changes", () => {
    expect(planBulkEdit([local("shell")], { iconColor: "blue" }).skipped).toEqual([]);
  });
});

describe("revertBulkEdit", () => {
  it("puts back the changed fields and keeps a later edit of another field", () => {
    const before = ssh("a", { username: "root", proxyJump: [inlineHop] }, { iconColor: "red" });
    const changes = { username: "ops", jumpHost: "bastion", iconColor: "" };
    const [update] = planBulkEdit([before], changes).updates;
    const editedSince = {
      ...update.after,
      config: { ...update.after.config, config: { ...update.after.config.config, port: 2222 } },
    };
    const reverted = revertBulkEdit(editedSince, before, changes);
    expect(reverted.iconColor).toBe("red");
    expect(reverted.config.config).toEqual({ ...before.config.config, port: 2222 });
  });

  it("removes a username the connection did not have", () => {
    const before = ssh("a");
    const changes = { username: "ops" };
    const [update] = planBulkEdit([before], changes).updates;
    expect(revertBulkEdit(update.after, before, changes)).toEqual(before);
  });

  it("leaves a connection of another type its settings", () => {
    const before = local("shell", { iconColor: "red" });
    const changes = { username: "ops", iconColor: "blue" };
    const [update] = planBulkEdit([before], changes).updates;
    expect(revertBulkEdit(update.after, before, changes)).toEqual(before);
  });
});

describe("skippedSummary", () => {
  it("names the skipped connections and why", () => {
    const plan = planBulkEdit([local("shell"), local("COM3"), ssh("bastion"), ssh("app")], {
      jumpHost: "bastion",
    });
    expect(skippedSummary(plan.skipped)).toBe(
      "Skipped: “shell”, “COM3” have no username or jump host; “bastion” can't be its own jump host."
    );
    expect(skippedSummary([])).toBe("");
  });
});
