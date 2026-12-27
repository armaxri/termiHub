import { useEffect, useState } from "react";
import { useDebouncedCallback } from "@/hooks/useDebounce";
import { checkCustomShellPath, type ShellPathProblem } from "@/services/api";

/** Debounce (ms) before a typed path is checked. */
export const SHELL_PATH_CHECK_DEBOUNCE_MS = 300;

/**
 * Why `path` cannot start, worded like the error a local-shell connection
 * shows when it connects with the same path (#6749, #7896). `opener` names
 * what cannot open it ("New terminal"), when that adds something.
 *
 * Settings ▸ Default shell ▸ Other shell… and a local-shell connection's
 * Shell executable path both say it this way (#9502).
 */
export function shellPathProblemMessage(
  path: string,
  problem: ShellPathProblem,
  opener?: string
): string {
  switch (problem) {
    case "notFound":
      return opener
        ? `The shell program ${path} was not found. ${opener} cannot open it.`
        : `The shell program ${path} was not found.`;
    case "isDirectory":
      return `The shell program ${path} is a directory, not a program.`;
    case "notExecutable":
      return `The shell program ${path} is not executable.`;
  }
}

/**
 * Checks a typed custom shell path as the user types (#7896, #9502): the one
 * check Settings' Other shell… and the connection editor's Shell executable
 * path share. Returns the problem for the current (trimmed) path, or `null`
 * while it is blank, not yet checked, or fine. An empty `path` checks nothing.
 *
 * A result is kept with the path it is for, so a late answer for an earlier
 * path never shows against the current one. A failed check is not a wrong
 * path: it shows no problem.
 */
export function useShellPathCheck(path: string): ShellPathProblem | null {
  const trimmed = path.trim();
  const [checked, setChecked] = useState<{ path: string; problem: ShellPathProblem | null }>();

  const debouncedCheck = useDebouncedCallback((candidate: string) => {
    checkCustomShellPath(candidate)
      .then((problem) => setChecked({ path: candidate, problem }))
      .catch(() => setChecked({ path: candidate, problem: null }));
  }, SHELL_PATH_CHECK_DEBOUNCE_MS);
  useEffect(() => {
    if (!trimmed) {
      debouncedCheck.cancel();
      return;
    }
    debouncedCheck(trimmed);
    return () => debouncedCheck.cancel();
  }, [trimmed, debouncedCheck]);

  return trimmed && checked?.path === trimmed ? checked.problem : null;
}
