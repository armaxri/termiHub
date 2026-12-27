import { describe, it, expect, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  toast: { progress: vi.fn() },
}));
vi.mock("@/components/ui", () => ({ toast: mocks.toast }));

import { runProgressToast } from "./runProgressToast";

describe("runProgressToast (#8581)", () => {
  beforeEach(() => {
    mocks.toast.progress.mockClear();
  });

  it("shows each step through the shared progress toast, with Stop (#9497)", () => {
    const onStop = vi.fn();
    const show = runProgressToast({ id: "t1", title: "Running automation “Health”…", onStop });
    show("Step 2 of 3 in Bash 2");
    expect(mocks.toast.progress).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "t1",
        title: "Running automation “Health”…",
        description: "Step 2 of 3 in Bash 2",
        onStop,
        stopTestId: "automation-progress-stop",
        hideTestId: "automation-progress-hide",
      })
    );
  });

  it("asks for the link again at every update (#8584)", () => {
    let held = false;
    const link = { label: "Show output", onClick: vi.fn() };
    const show = runProgressToast({
      id: "t1",
      title: "Running…",
      onStop: vi.fn(),
      link: () => (held ? link : undefined),
    });
    show("Step 1 of 2");
    expect(mocks.toast.progress.mock.calls[0][0].link).toBeUndefined();
    held = true;
    show("Step 2 of 2");
    expect(mocks.toast.progress.mock.calls[1][0].link).toBe(link);
  });
});
