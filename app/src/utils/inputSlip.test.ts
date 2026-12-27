import { describe, it, expect, vi, beforeEach } from "vitest";
import { toast } from "@/components/ui";
import { INPUT_SLIP_DURATION, toastInputSlip } from "./inputSlip";

describe("toastInputSlip (#9501)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("raises a short warning kept out of Recent notifications, never an error", () => {
    const warning = vi.spyOn(toast, "warning").mockReturnValue("t1");
    const error = vi.spyOn(toast, "error");

    expect(toastInputSlip("Can't do that")).toBe("t1");

    expect(warning).toHaveBeenCalledWith("Can't do that", {
      duration: INPUT_SLIP_DURATION,
      history: false,
    });
    expect(Number.isFinite(INPUT_SLIP_DURATION)).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });
});
