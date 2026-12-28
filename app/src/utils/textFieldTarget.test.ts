import { describe, it, expect } from "vitest";
import { isTextFieldTarget } from "./textFieldTarget";

function el(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.firstElementChild as HTMLElement;
}

describe("isTextFieldTarget", () => {
  it("is true for text inputs, textareas and contenteditables", () => {
    expect(isTextFieldTarget(el('<input type="text" />'))).toBe(true);
    expect(isTextFieldTarget(el("<input />"))).toBe(true);
    expect(isTextFieldTarget(el('<input type="search" />'))).toBe(true);
    expect(isTextFieldTarget(el("<textarea></textarea>"))).toBe(true);
    expect(isTextFieldTarget(el('<div contenteditable="true"></div>'))).toBe(true);
  });

  it("is true for an element inside a contenteditable", () => {
    const host = el('<div contenteditable="true"><span>x</span></div>');
    expect(isTextFieldTarget(host.querySelector("span"))).toBe(true);
  });

  it("is false for rows, buttons and inputs that take no text", () => {
    expect(isTextFieldTarget(el('<div role="treeitem"></div>'))).toBe(false);
    expect(isTextFieldTarget(el("<button></button>"))).toBe(false);
    expect(isTextFieldTarget(el('<input type="checkbox" />'))).toBe(false);
    expect(isTextFieldTarget(el('<input type="radio" />'))).toBe(false);
    expect(isTextFieldTarget(null)).toBe(false);
  });
});
