import type { RemoteDesktopInput } from "@/types/remoteDesktop";

/**
 * Keyboard input for the remote desktop canvas: which key events go to the
 * remote, and with which character (#6929).
 *
 * The canvas sends the physical key (`KeyboardEvent.code`) for every key. RFB
 * (VNC) keysyms are *characters*, though, so the physical key alone types the
 * US character at that position — on a German keyboard `z`/`y` swap, `ö` types
 * `;` and AltGr/Option characters are lost. A printable key therefore also
 * carries the X11 keysym of the character the user's layout produced
 * (`KeyboardEvent.key`). Scancode protocols (RDP) ignore it.
 *
 * - **Dead keys** (`^`, `´` on German) compose locally: the dead key itself is
 *   not sent, and the next key sends the composed character (`â`, or `^` after
 *   Space).
 * - **AltGr / Option characters** (`@` from AltGr+Q or Option+L) are sent
 *   without the modifier that produced them: the held Ctrl/Alt keys are
 *   released on the remote around the character and pressed again, so the
 *   remote sees `@`, not Ctrl+Alt+`@`.
 * - **Releases mirror presses**: a key-up sends the keysym its key-down sent,
 *   even when Shift went up first.
 *
 * Meta (⌘) handling is unchanged here (#6930).
 */

/** The `KeyboardEvent` fields the translator reads. */
export interface KeyEventLike {
  code: string;
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  getModifierState?: (key: string) => boolean;
}

/** `KeyboardEvent.key` values of a key that composes locally. */
const COMPOSING_KEYS = new Set(["Dead", "Process"]);

/** Held modifiers that can produce a character (AltGr = Ctrl+Alt on Windows). */
const CHARACTER_MODIFIER_CODES = ["ControlLeft", "ControlRight", "AltLeft", "AltRight"];

/**
 * The X11 keysym of a single produced character, or `undefined` when `key` is
 * not one printable character (`"Enter"`, `"Shift"`, `"Dead"`, `""`, a control
 * character). Latin-1 characters are their own keysym; everything else uses
 * the Unicode keysym range `0x01000000 + code point`.
 */
export function characterKeysym(key: string): number | undefined {
  const chars = Array.from(key);
  if (chars.length !== 1) return undefined;
  const cp = chars[0].codePointAt(0);
  if (cp === undefined || cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return undefined;
  if (cp <= 0xff) return cp;
  return 0x01000000 + cp;
}

/** Whether `key` is a plain ASCII letter or digit (a shortcut, not a character). */
function isAsciiAlphanumeric(key: string): boolean {
  return /^[A-Za-z0-9]$/.test(key);
}

/**
 * Whether the held Ctrl/Alt modifiers *produced* this character rather than
 * forming a shortcut with it: AltGr (any platform), Option on macOS, or
 * Windows' Ctrl+Alt standing in for AltGr. Alt+letter/digit stays a shortcut.
 */
export function modifierProducedCharacter(e: KeyEventLike): boolean {
  if (e.metaKey) return false;
  if (e.getModifierState?.("AltGraph")) return true;
  return e.altKey && !isAsciiAlphanumeric(e.key);
}

/**
 * Stateful translator from DOM key events to remote-desktop key inputs. One
 * per canvas; reset with {@link KeyTranslator.releaseAll} on focus loss.
 */
export class KeyTranslator {
  /** Held keys by code, with the keysym their press sent (if any). */
  private held = new Map<string, number | undefined>();
  /** Codes of pressed dead/composing keys whose key-up must be swallowed. */
  private composing = new Set<string>();

  /** How many keys this translator holds on the remote. */
  get heldCount(): number {
    return this.held.size;
  }

  /** The inputs to send for a key-down. */
  keyDown(e: KeyEventLike): RemoteDesktopInput[] {
    const { code } = e;
    if (e.isComposing || COMPOSING_KEYS.has(e.key)) {
      this.composing.add(code);
      return [];
    }
    // Auto-repeat keeps the keysym of the first press, so the release matches.
    const keysym = this.held.has(code) ? this.held.get(code) : characterKeysym(e.key);
    const press = keyInput(code, true, keysym);
    if (keysym !== undefined && modifierProducedCharacter(e)) {
      const modifiers = CHARACTER_MODIFIER_CODES.filter((m) => this.held.has(m));
      this.held.set(code, keysym);
      return [
        ...modifiers.map((m) => keyInput(m, false, this.held.get(m))),
        press,
        ...modifiers.map((m) => keyInput(m, true, this.held.get(m))),
      ];
    }
    this.held.set(code, keysym);
    return [press];
  }

  /** The inputs to send for a key-up. */
  keyUp(e: Pick<KeyEventLike, "code">): RemoteDesktopInput[] {
    const { code } = e;
    if (this.composing.delete(code)) return [];
    const keysym = this.held.get(code);
    this.held.delete(code);
    return [keyInput(code, false, keysym)];
  }

  /** Release every held key (focus loss); returns the key-ups to send. */
  releaseAll(): RemoteDesktopInput[] {
    const releases = [...this.held].map(([code, keysym]) => keyInput(code, false, keysym));
    this.held.clear();
    this.composing.clear();
    return releases;
  }
}

function keyInput(code: string, pressed: boolean, keysym: number | undefined): RemoteDesktopInput {
  return keysym === undefined
    ? { kind: "key", code, pressed }
    : { kind: "key", code, pressed, keysym };
}
