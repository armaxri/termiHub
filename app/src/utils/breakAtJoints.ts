/**
 * Where a long path, host or URL may wrap (#6392). `overflow-wrap: anywhere`
 * broke them at any letter (`/var/log/kube-exec-with-a-long-fol` / `der`), so
 * a token now wraps only at its joints: after `/ \ - _ . : @`. The pieces this
 * returns are rendered with a `<wbr>` between them by `BreakableToken`; plain
 * words have no joints and stay whole.
 *
 * A run of joints is one joint (`https://` breaks after the second `/`, never
 * between the two), a joint that starts a word does not break it (`/var` stays
 * whole), and a joint at the end of a word adds nothing (the space after it is
 * already a break). A port stays with its host (#8420): `example.com:15432`
 * never wraps as `example.com:` / `15432`.
 */

/** The characters a token may wrap after. */
export const TOKEN_JOINTS = "/\\-_.:@";

const isJoint = (ch: string | undefined): boolean => ch !== undefined && TOKEN_JOINTS.includes(ch);
const isSpace = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);

/** A `:` at `i` that starts a port: up to five digits, then the token ends or a path goes on. */
const startsPort = (text: string, i: number): boolean =>
  text[i] === ":" && /^\d{1,5}(?![\w])/.test(text.slice(i + 1));

/**
 * `text` split right after each joint it may wrap at. Joining the pieces gives
 * `text` back; each piece has no wrap point of its own, so splitting a piece
 * again returns it unchanged.
 */
export function breakAtJoints(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  // Where the current run of joints began, or -1 outside a run.
  let runStart = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!isJoint(ch)) {
      runStart = -1;
      continue;
    }
    if (runStart === -1) runStart = i;
    const next = text[i + 1];
    const endsRun = !isJoint(next);
    const wordGoesOn = next !== undefined && !isSpace(next);
    const startsWord = runStart === 0 || isSpace(text[runStart - 1]);
    if (endsRun && wordGoesOn && !startsWord && !startsPort(text, i)) {
      pieces.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  pieces.push(text.slice(start));
  return pieces;
}
