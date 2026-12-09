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
 * - **⌘ sends Ctrl on macOS** (#6930): with {@link KeyTranslator.commandSendsControl}
 *   on, the ⌘ Command keys reach the remote as Ctrl, so ⌘C/⌘V/⌘A/⌘Z do what a
 *   Mac user means on Windows instead of opening Win+V clipboard history.
 *   macOS delivers no key-up for a key pressed while ⌘ is held, so such a key
 *   is sent as a press *and* release at once (auto-repeat taps again).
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

/** What the macOS ⌘ Command key sends to the remote (#6930). */
export type CommandKeyMode = "ctrl" | "meta";

/**
 * Whether ⌘ goes to the remote as Ctrl (#6930): on macOS unless the user chose
 * the Windows key. Elsewhere the Meta key is the Windows/Super key itself.
 */
export function commandSendsControl(setting: CommandKeyMode | undefined, mac: boolean): boolean {
  return mac && setting !== "meta";
}

/** The Ctrl key each ⌘ Command key sends when mapped. */
const COMMAND_TO_CONTROL: Record<string, string> = {
  MetaLeft: "ControlLeft",
  MetaRight: "ControlRight",
  OSLeft: "ControlLeft",
  OSRight: "ControlRight",
};

/** Modifier keys: their key-ups arrive even while ⌘ is held. */
const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "CapsLock",
  "Fn",
]);

/** A key held on the remote: the code it was sent as, and its keysym (if any). */
interface HeldKey {
  sent: string;
  keysym: number | undefined;
}

/**
 * Stateful translator from DOM key events to remote-desktop key inputs. One
 * per canvas; reset with {@link KeyTranslator.releaseAll} on focus loss.
 */
export class KeyTranslator {
  /** Held keys by physical code, with what their press sent. */
  private held = new Map<string, HeldKey>();
  /** Codes of pressed dead/composing keys whose key-up must be swallowed. */
  private composing = new Set<string>();
  /** Codes sent as press+release under a mapped ⌘; their late key-up is swallowed. */
  private tapped = new Set<string>();

  /**
   * Send the ⌘ Command keys as Ctrl (#6930). Changing it while ⌘ is held is
   * safe: a release always sends the code its press sent.
   */
  commandSendsControl: boolean;

  constructor(options: { commandSendsControl?: boolean } = {}) {
    this.commandSendsControl = options.commandSendsControl ?? false;
  }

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
    // Auto-repeat keeps what the first press sent, so the release matches.
    const previous = this.held.get(code);
    const sent = previous?.sent ?? this.sentCode(code);
    const keysym = previous ? previous.keysym : characterKeysym(e.key);
    const press = keyInput(sent, true, keysym);
    if (!MODIFIER_CODES.has(code) && this.holdsMappedCommand()) {
      // macOS sends no key-up for a key pressed while ⌘ is down, so the
      // remote would hold (and repeat) it: type it now instead.
      this.tapped.add(code);
      return [press, keyInput(sent, false, keysym)];
    }
    this.tapped.delete(code);
    if (keysym !== undefined && modifierProducedCharacter(e)) {
      const modifiers = CHARACTER_MODIFIER_CODES.flatMap((m) => {
        const key = this.held.get(m);
        return key ? [key] : [];
      });
      this.held.set(code, { sent, keysym });
      return [
        ...modifiers.map((m) => keyInput(m.sent, false, m.keysym)),
        press,
        ...modifiers.map((m) => keyInput(m.sent, true, m.keysym)),
      ];
    }
    this.held.set(code, { sent, keysym });
    return [press];
  }

  /** The inputs to send for a key-up. */
  keyUp(e: Pick<KeyEventLike, "code">): RemoteDesktopInput[] {
    const { code } = e;
    if (this.composing.delete(code)) return [];
    if (this.tapped.delete(code)) return [];
    const key = this.held.get(code);
    this.held.delete(code);
    const sent = key?.sent ?? this.sentCode(code);
    // ⌘ and Ctrl both held send one Ctrl: it goes up with the last of them.
    if ([...this.held.values()].some((other) => other.sent === sent)) return [];
    return [keyInput(sent, false, key?.keysym)];
  }

  /** Release every held key (focus loss); returns the key-ups to send. */
  releaseAll(): RemoteDesktopInput[] {
    const releases = new Map<string, RemoteDesktopInput>();
    for (const { sent, keysym } of this.held.values()) {
      if (!releases.has(sent)) releases.set(sent, keyInput(sent, false, keysym));
    }
    this.held.clear();
    this.composing.clear();
    this.tapped.clear();
    return [...releases.values()];
  }

  /** The code a newly pressed physical key is sent as. */
  private sentCode(code: string): string {
    return (this.commandSendsControl && COMMAND_TO_CONTROL[code]) || code;
  }

  /** Whether a ⌘ key held right now was sent as Ctrl. */
  private holdsMappedCommand(): boolean {
    for (const [code, key] of this.held) {
      if (code in COMMAND_TO_CONTROL && key.sent !== code) return true;
    }
    return false;
  }
}

function keyInput(code: string, pressed: boolean, keysym: number | undefined): RemoteDesktopInput {
  return keysym === undefined
    ? { kind: "key", code, pressed }
    : { kind: "key", code, pressed, keysym };
}
