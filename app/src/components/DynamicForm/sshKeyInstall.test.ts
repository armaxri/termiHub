import { describe, it, expect } from "vitest";
import { t } from "@/i18n/catalog";
import {
  formPassword,
  installBlocker,
  installFailureFor,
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

describe("installFailureFor (#10127)", () => {
  const SETTINGS = { host: "h", username: "ci", port: 22 };
  const authFailed = (reason?: string, acceptedMethods: string[] = []) => ({
    code: "auth_failed",
    message: "Authentication failed",
    details: reason ? { authFailure: { reason, acceptedMethods } } : null,
  });

  it("asks for the password again, in the shared sign-in wording, when it was wrong", () => {
    const failure = installFailureFor(authFailed(), SETTINGS);
    expect(failure).toEqual({
      kind: "password",
      message: t("connection.hint.auth.sshPassword"),
    });
  });

  it("ends on Copy public key when the server does not take passwords", () => {
    const failure = installFailureFor(authFailed("methodNotOffered", ["publickey"]), SETTINGS);
    expect(failure.kind).toBe("result");
    if (failure.kind !== "result") return;
    expect(failure.result.kind).toBe("error");
    expect(failure.result.offerCopy).toBe(true);
    expect(failure.result.message).toContain(t("connection.heading.auth.methodPassword"));
    expect(failure.result.message).toContain("can't install the key for you");
    expect(failure.result.detail).toContain("~/.ssh/authorized_keys");
  });

  it("heads an unreachable host like the connect screen, with the raw text for Details", () => {
    const failure = installFailureFor(
      { code: "unreachable", message: "Connection failed: no route to host", details: null },
      SETTINGS
    );
    expect(failure.kind).toBe("connect");
    if (failure.kind !== "connect") return;
    expect(failure.failure.heading).toBe(t("connection.heading.unreachable"));
    expect(failure.failure.hint).toBeTruthy();
    expect(failure.failure.raw).toBe("Connection failed: no route to host");
  });

  it("heads a rejected host key like the editor's Test", () => {
    const failure = installFailureFor(
      { code: "host_key_untrusted", message: "Host key rejected by user", details: null },
      SETTINGS
    );
    expect(failure.kind).toBe("connect");
    if (failure.kind !== "connect") return;
    expect(failure.failure.heading).toBe("Host key not accepted");
    expect(failure.failure.hint).toBeTruthy();
  });
});
