import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveUnlessRefused, useRefusedSave, type RefusedSave } from "./useRefusedSave";

let container: HTMLDivElement;
let root: Root;
let latest: RefusedSave;

function Probe({ canSave }: { canSave: boolean }) {
  latest = useRefusedSave(canSave);
  return null;
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useRefusedSave (#8327)", () => {
  it("says Not saved after a refused click, until it can save", () => {
    act(() => root.render(<Probe canSave={false} />));
    expect(latest.refused).toBe(false);
    expect(latest.lead).toBeUndefined();
    act(() => latest.markRefused());
    expect(latest.refused).toBe(true);
    expect(latest.lead).toBe("Not saved. ");
    act(() => root.render(<Probe canSave={true} />));
    expect(latest.refused).toBe(false);
    // Broken again: nothing says Not saved before the next click.
    act(() => root.render(<Probe canSave={false} />));
    expect(latest.lead).toBeUndefined();
  });
});

describe("saveUnlessRefused (#8325)", () => {
  it("refuses without a promise, so the button shows no success", () => {
    const refuse = vi.fn();
    const save = vi.fn(() => Promise.resolve());
    expect(saveUnlessRefused(false, refuse, save)).toBeUndefined();
    expect(refuse).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
  });

  it("saves, and hands back the save's promise", async () => {
    const refuse = vi.fn();
    const done = Promise.resolve();
    expect(saveUnlessRefused(true, refuse, () => done)).toBe(done);
    expect(refuse).not.toHaveBeenCalled();
    await done;
  });
});
