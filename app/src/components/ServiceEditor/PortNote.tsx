import { t, tf } from "@/i18n/catalog";
import { getPlatform, type Platform } from "@/utils/platform";
import type { ServiceContext } from "@/utils/serviceModel";
import { Button } from "@/components/ui";
import { ServiceEditorWarning } from "./ServiceEditorShell";

/** The first port from `port` on that no service of this computer is set to. */
export function freePort(port: number, context: Pick<ServiceContext, "usedPorts">): number {
  for (let next = port; next <= 65535; next += 1) {
    if (!context.usedPorts?.has(next)) return next;
  }
  return port;
}

/**
 * The service of this computer that is set to `port`, other than `own`, and the
 * next port nobody is set to.
 */
export function portTaken(
  port: number | "",
  own: string | undefined,
  context: Pick<ServiceContext, "usedPorts" | "portUsers">
): { port: number; name: string; free: number } | undefined {
  if (port === "") return undefined;
  const user = context.portUsers?.get(port);
  if (!user || user.id === own) return undefined;
  return { port, name: user.name, free: freePort(port + 1, context) };
}

/**
 * What a TFTP server's port means to a device: they ask on 69. That only an
 * administrator may open it on Linux, {@link PrivilegedPortNote} says, as for
 * every port below 1024 (#10149).
 */
export function tftpPortNote(port: number | "", onAgent: boolean): string {
  if (port === 69) {
    return t(onAgent ? "server.editor.tftp.69.agent" : "server.editor.tftp.69.free");
  }
  return tf("server.editor.tftp.other", { port: port === "" ? "?" : String(port) });
}

/** Ports below this one need administrator rights on Linux (#10149). */
const FIRST_UNPRIVILEGED_PORT = 1024;

/**
 * Whether `port` needs administrator rights where it opens: below 1024, on
 * this computer when it runs Linux (#10149). An agent's system is not known.
 */
export function needsAdministrator(
  port: number | "",
  onThisComputer: boolean,
  platform: Platform = getPlatform()
): boolean {
  return (
    onThisComputer &&
    platform === "linux" &&
    port !== "" &&
    port > 0 &&
    port < FIRST_UNPRIVILEGED_PORT
  );
}

interface PrivilegedPortNoteProps {
  testId: string;
  port: number | "";
  onThisComputer: boolean;
  platform?: Platform;
}

/**
 * "On Linux, only an administrator may open a port below 1024", as a warning
 * under the port of a tunnel or file server (#10149). It warns, never refuses:
 * Save stays, for whoever starts termiHub so or allows it.
 */
export function PrivilegedPortNote({
  testId,
  port,
  onThisComputer,
  platform = getPlatform(),
}: PrivilegedPortNoteProps) {
  if (!needsAdministrator(port, onThisComputer, platform)) return null;
  return (
    <ServiceEditorWarning testId={`${testId}-port-privileged`}>
      {t("service.editor.portPrivileged")}
    </ServiceEditorWarning>
  );
}

interface PortTakenNoteProps {
  testId: string;
  taken: { port: number; name: string; free: number };
  onUse: (port: number) => void;
}

/**
 * "Port 8080 is used by “Release builds”. Use 8081", as a warning (#8418): two
 * services set to one port cannot both run, so it looks like a problem to
 * solve, with the warning glyph every warning draws.
 */
export function PortTakenNote({ testId, taken, onUse }: PortTakenNoteProps) {
  return (
    <ServiceEditorWarning testId={`${testId}-port-taken`}>
      {tf("service.editor.portTaken", { port: String(taken.port), name: taken.name })}{" "}
      <Button
        variant="link"
        className="service-editor__warning-link"
        onClick={() => onUse(taken.free)}
        data-testid={`${testId}-use-port`}
      >
        {tf("service.next.usePort", { port: String(taken.free) })}
      </Button>
    </ServiceEditorWarning>
  );
}

/** "Port 8080 is taken": the footer's part for {@link PortTakenNote} (#8418). */
export function portTakenShort(taken: { port: number } | undefined): string | undefined {
  return taken ? tf("service.editor.portTakenShort", { port: String(taken.port) }) : undefined;
}
