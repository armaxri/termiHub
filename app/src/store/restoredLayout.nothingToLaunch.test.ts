// @vitest-environment node
/**
 * Why a workspace launch opened nothing (#9277), for its toast: the reasons
 * the restore gives for the tabs it skipped, said once.
 */
import { describe, expect, it } from "vitest";
import { DELETED_CONNECTION_REASON } from "@/utils/workspaceTabKinds";
import { nothingToLaunchReason } from "./restoredLayout";

const deleted = (title: string) => ({ title, reason: DELETED_CONNECTION_REASON });

describe("nothingToLaunchReason", () => {
  it("says a workspace has no tabs", () => {
    expect(nothingToLaunchReason([])).toBe("It has no tabs.");
  });

  it("says its connection, or how many, were deleted", () => {
    expect(nothingToLaunchReason([deleted("a")])).toBe("Its connection was deleted.");
    expect(nothingToLaunchReason([deleted("a"), deleted("b"), deleted("c")])).toBe(
      "Its 3 connections were deleted."
    );
  });

  it("names mixed reasons tab by tab", () => {
    expect(
      nothingToLaunchReason([deleted("a"), { title: "notes", reason: "it was never saved" }])
    ).toBe(
      "Couldn't reopen 2 tabs: a (its connection no longer exists), notes (it was never saved)."
    );
  });
});
