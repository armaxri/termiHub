import { describe, expect, it, vi } from "vitest";
import { createSessionSaverRole } from "./sessionSaverRole";

describe("createSessionSaverRole (#7303)", () => {
  it("assumes the fallback until the backend answers", () => {
    const main = createSessionSaverRole({
      resolve: async () => true,
      fallback: true,
      onGained: vi.fn(),
    });
    const secondary = createSessionSaverRole({
      resolve: async () => false,
      fallback: false,
      onGained: vi.fn(),
    });
    expect(main.isSaver()).toBe(true);
    expect(secondary.isSaver()).toBe(false);
  });

  it("a window recreated by the Dock reopen saves without taking anything over", async () => {
    const onGained = vi.fn();
    const role = createSessionSaverRole({ resolve: async () => true, fallback: false, onGained });
    await role.refresh();
    expect(role.isSaver()).toBe(true);
    // Booting as the saver is not a takeover: nothing to re-save yet.
    expect(onGained).not.toHaveBeenCalled();
  });

  it("a secondary window takes the role over once the main window is gone", async () => {
    const onGained = vi.fn();
    let elected = false;
    const role = createSessionSaverRole({
      resolve: async () => elected,
      fallback: false,
      onGained,
    });
    await role.refresh();
    expect(role.isSaver()).toBe(false);

    elected = true; // the main window closed
    await role.refresh();
    expect(role.isSaver()).toBe(true);
    expect(onGained).toHaveBeenCalledTimes(1);

    // Still the saver: no second takeover.
    await role.refresh();
    expect(onGained).toHaveBeenCalledTimes(1);
  });

  it("keeps the role it has when the backend cannot be asked", async () => {
    const onError = vi.fn();
    const role = createSessionSaverRole({
      resolve: async () => {
        throw new Error("no ipc");
      },
      fallback: true,
      onGained: vi.fn(),
      onError,
    });
    await role.refresh();
    expect(role.isSaver()).toBe(true);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("ignores an answer that a newer question overtook", async () => {
    const answers: Array<(value: boolean) => void> = [];
    const role = createSessionSaverRole({
      resolve: () => new Promise<boolean>((resolve) => answers.push(resolve)),
      fallback: false,
      onGained: vi.fn(),
    });
    const first = role.refresh();
    const second = role.refresh();
    answers[1](false);
    await second;
    answers[0](true); // stale: asked before the newer question
    await first;
    expect(role.isSaver()).toBe(false);
  });
});
