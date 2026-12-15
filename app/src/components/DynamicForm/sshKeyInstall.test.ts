import { describe, it, expect } from "vitest";
import {
  formPassword,
  installBlocker,
  installResultFor,
  installTargetLabel,
  jumpHostCount,
} from "./sshKeyInstall";

describe("sshKeyInstall helpers (#7076)", () => {
  it("labels the target user@host with a non-default port", () => {
    expect(installTargetLabel({ username: "ci", host: "h", port: 22 })).toBe("ci@h");
    expect(installTargetLabel({ username: "ci", host: "h", port: "2222" })).toBe("ci@h:2222");
    expect(installTargetLabel({ host: "h" })).toBe("h");
  });

  it("counts jump hosts under either key", () => {
    expect(jumpHostCount({})).toBe(0);
    expect(jumpHostCount({ proxyJump: [{}, {}] })).toBe(2);
    expect(jumpHostCount({ jumpHosts: [{}] })).toBe(1);
  });

  it("blocks the install until host and username are set", () => {
    expect(installBlocker({ host: " ", username: "u" })).toContain("Host");
    expect(installBlocker({ host: "h", username: "" })).toContain("Username");
    expect(installBlocker({ host: "h", username: "u" })).toBeNull();
  });

  it("prefills only a string password", () => {
    expect(formPassword({ password: "p" })).toBe("p");
    expect(formPassword({ password: 3 })).toBe("");
    expect(formPassword({})).toBe("");
  });

  it("maps every outcome to a result line", () => {
    expect(installResultFor({ kind: "installed" }, "ci@h").kind).toBe("success");
    expect(installResultFor({ kind: "alreadyInstalled" }, "ci@h").kind).toBe("info");
    const noShell = installResultFor({ kind: "noPosixShell" }, "ci@h");
    expect(noShell.kind).toBe("error");
    expect(noShell.offerCopy).toBe(true);
    const failed = installResultFor({ kind: "failed", reason: "disk full" }, "ci@h");
    expect(failed).toMatchObject({ kind: "error", detail: "disk full" });
  });
});
