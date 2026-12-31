/**
 * What a status-bar count chip shows (#9915): its full form, as the bar draws
 * it with room, and the number its short form keeps when the bar runs out of
 * room. The short form draws the count the chip's mark is about, which need
 * not be the full form's leading number.
 */
export function statusBarCountForms(chip: Element): { full: string; short: string | null } {
  const full = chip.cloneNode(true) as Element;
  full.querySelectorAll(".status-bar__count--short").forEach((node) => node.remove());
  const short =
    chip.querySelector(".status-bar__count--short") ?? chip.querySelector(".status-bar__count");
  return { full: (full.textContent ?? "").trim(), short: short?.textContent ?? null };
}
