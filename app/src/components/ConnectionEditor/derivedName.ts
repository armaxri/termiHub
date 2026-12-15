/**
 * The name a connection gets from its target while the user has not typed one
 * (#6646): `ops@build.example.com` for SSH, `/dev/ttyUSB0` for serial, the
 * container for Docker. The editor shows it as the Name field's placeholder
 * and saves it when Name is left empty, so the user never has to invent a name
 * before the connection can be saved.
 */

/** A non-empty trimmed string setting, or `undefined`. */
function text(settings: Record<string, unknown>, key: string): string | undefined {
  const value = settings[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** `user@host`, or `host` when the form has no user. */
function userAtHost(settings: Record<string, unknown>, host: string): string {
  const user = text(settings, "username");
  return user ? `${user}@${host}` : host;
}

/** The last path segment of a shell path (`/bin/zsh` → `zsh`). */
function shellName(shell: string): string {
  const segment = shell.split(/[\\/]/).pop() ?? shell;
  return segment.replace(/\.exe$/i, "") || shell;
}

/**
 * The name the target suggests for a connection of `typeId` with `settings`.
 * A type whose target is not filled in yet, and a plugin type, fall back to
 * `typeLabel` (the type's display name), so a fresh form always has one.
 */
export function deriveConnectionName(
  typeId: string,
  settings: Record<string, unknown>,
  typeLabel: string
): string {
  switch (typeId) {
    case "ssh":
    case "telnet":
    case "ftp":
    case "remote": {
      const host = text(settings, "host");
      if (host) return userAtHost(settings, host);
      break;
    }
    case "rdp":
    case "vnc": {
      const host = text(settings, "host");
      if (host) return host;
      break;
    }
    case "serial": {
      const device = text(settings, "port");
      if (device) return device;
      break;
    }
    case "docker": {
      const mode = text(settings, "containerMode") ?? "new";
      const target =
        mode === "existing"
          ? text(settings, "existingContainer")
          : mode === "compose"
            ? text(settings, "composeService")
            : text(settings, "image");
      if (target) return target;
      break;
    }
    case "wsl": {
      const distribution = text(settings, "distribution");
      if (distribution) return distribution;
      break;
    }
    case "local": {
      const shell =
        text(settings, "shell") === "custom"
          ? text(settings, "customShellPath")
          : text(settings, "shell");
      if (shell) return shellName(shell);
      break;
    }
    default:
      break;
  }
  return typeLabel.trim() || typeId;
}

/**
 * `base`, or `base 2`, `base 3`, … — the first that no name in `taken`
 * (lower-cased, trimmed) already uses, so a derived name never trips the
 * duplicate-name check.
 */
export function uniqueName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base.trim().toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}
