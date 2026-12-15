/**
 * The inline folder name field keeps what was typed when focus leaves it
 * (#6843): a valid name commits, an empty or unchanged one cancels, and an
 * invalid one keeps the input open with its message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { TooltipProvider } from "@/components/ui";
import { typeInto } from "@/test/dirtyDismiss";
import { InlineFolderInput } from "./InlineFolderInput";

const q = (testId: string) => document.querySelector(`[data-testid="${testId}"]`) as HTMLElement;
const input = () => q("inline-folder-name-input") as HTMLInputElement | null;

describe("InlineFolderInput — blur (#6843)", () => {
  let container: HTMLDivElement;
  let root: Root;
  let elsewhere: HTMLButtonElement;
  const onConfirm = vi.fn();
  const onCancel = vi.fn();

  beforeEach(() => {
    onConfirm.mockReset();
    onCancel.mockReset();
    container = document.createElement("div");
    document.body.appendChild(container);
    elsewhere = document.createElement("button");
    document.body.appendChild(elsewhere);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    elsewhere.remove();
  });

  function render(props: Partial<React.ComponentProps<typeof InlineFolderInput>> = {}) {
    act(() =>
      root.render(
        React.createElement(TooltipProvider, {
          delayDuration: 0,
          children: React.createElement(InlineFolderInput, {
            depth: 0,
            onConfirm,
            onCancel,
            ...props,
          }),
        })
      )
    );
    expect(document.activeElement).toBe(input());
  }

  const blur = () => act(() => elsewhere.focus());

  it("commits a valid typed name", () => {
    render({ validate: () => null });
    typeInto("inline-folder-name-input", "  Edge  ");
    blur();
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith("Edge");
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("commits without a validator too", () => {
    render();
    typeInto("inline-folder-name-input", "Edge");
    blur();
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith("Edge");
  });

  it("cancels an empty name as a blur, without a message", () => {
    render({ validate: () => "Enter a name." });
    typeInto("inline-folder-name-input", "   ");
    blur();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledExactlyOnceWith("blur");
    expect(q("inline-folder-error")).toBeNull();
  });

  it("cancels a rename left unchanged", () => {
    render({ initialName: "Work", validate: () => null });
    blur();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledExactlyOnceWith("blur");
  });

  it("keeps a clashing name open with the validator's message", () => {
    const message = "“Prod” already exists here. Choose another name.";
    render({ validate: (name) => (name === "Prod" ? message : null) });
    typeInto("inline-folder-name-input", "Prod");
    blur();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(input()?.value).toBe("Prod");
    expect(q("inline-folder-error")?.textContent).toBe(message);
    expect(input()?.getAttribute("aria-invalid")).toBe("true");
  });

  it("never confirms after Escape cancelled it", () => {
    render({ validate: () => null });
    typeInto("inline-folder-name-input", "Edge");
    act(() => {
      input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    blur();
    expect(onCancel).toHaveBeenCalledExactlyOnceWith("escape");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("confirms once when Enter is followed by a blur", () => {
    render({ validate: () => null });
    typeInto("inline-folder-name-input", "Edge");
    act(() => {
      input()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    blur();
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith("Edge");
  });
});
