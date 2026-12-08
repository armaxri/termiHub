import type { SerialPortInfo } from "@/types/generated/SerialPortInfo";
import { compareNames } from "./locale";

/**
 * Natural-order comparator for serial port names: embedded numbers compare
 * numerically, so `COM3 < COM9 < COM10 < COM27` and
 * `/dev/ttyUSB2 < /dev/ttyUSB10` (#5066). Built on the shared numeric
 * `Intl.Collator` ({@link compareNames}), with a code-unit tie-break so the
 * order is total and deterministic.
 */
export function compareSerialPorts(a: string, b: string): number {
  const byName = compareNames(a, b);
  if (byName !== 0) return byName;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Return a de-duplicated, naturally ordered copy of `ports`.
 *
 * The backend already reports ports in natural order; this is applied on the
 * frontend too so a list from an older remote agent (which may report raw OS
 * enumeration order) is shown the same way.
 */
export function sortSerialPorts(ports: readonly string[]): string[] {
  return [...new Set(ports)].sort(compareSerialPorts);
}

/** A detected serial port: its path and, when the OS reports them, its device's details. */
export type SerialPortDevice = SerialPortInfo;

/**
 * The name of the device behind a port (#6932): the OS's product / friendly
 * name, else the maker, else the USB ids. `undefined` when nothing is known.
 */
export function serialDeviceName(port: SerialPortDevice): string | undefined {
  const name = port.description?.trim() || port.manufacturer?.trim();
  if (name) return name;
  if (port.vendorId && port.productId) return `USB device ${port.vendorId}:${port.productId}`;
  return undefined;
}

/**
 * How a port is listed (#6932): "CP2102 USB to UART — /dev/cu.usbserial-110",
 * or the bare path when nothing is known. A name that already contains the
 * path (Windows' "USB Serial Device (COM5)") is shown as it is.
 */
export function serialPortLabel(port: SerialPortDevice): string {
  const name = serialDeviceName(port);
  if (!name) return port.path;
  return name.includes(port.path) ? name : `${name} — ${port.path}`;
}

/** The `cu.` twin of a macOS dial-in path (`/dev/tty.X` → `/dev/cu.X`), if it is one. */
function macosCalloutTwin(path: string): string | undefined {
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  return file.startsWith("tty.") ? `${path.slice(0, slash + 1)}cu.${file.slice(4)}` : undefined;
}

/**
 * Whether `value` is one of the detected `ports`. A macOS `tty.*` path counts
 * as present when its `cu.*` twin is listed, since the list shows only the
 * `cu.*` entry of each device (#6932).
 */
export function isSerialPortListed(value: string, ports: readonly string[]): boolean {
  if (ports.includes(value)) return true;
  const twin = macosCalloutTwin(value);
  return twin !== undefined && ports.includes(twin);
}

/** How closely `port` is the same device as `known`: 2 = same serial number, 1 = same model. */
function identityMatch(port: SerialPortDevice, known: SerialPortDevice): 0 | 1 | 2 {
  if (!known.vendorId || !known.productId) return 0;
  if (port.vendorId !== known.vendorId || port.productId !== known.productId) return 0;
  return known.serialNumber && port.serialNumber === known.serialNumber ? 2 : 1;
}

/**
 * The detected ports ordered for a "port not found" pick (#6932): those with
 * the same USB identity as the missing port's last known device first (the
 * same serial number before the same model), the rest in their listed order.
 * `sameDevice` marks the ports whose identity matches.
 */
export function rankSerialPortsFor(
  ports: readonly SerialPortDevice[],
  known: SerialPortDevice | undefined
): { port: SerialPortDevice; sameDevice: boolean }[] {
  const scored = ports.map((port, index) => ({
    port,
    index,
    score: known ? identityMatch(port, known) : 0,
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ port, score }) => ({ port, sameDevice: score > 0 }));
}

/**
 * The last details seen per port in this session, newest wins (#6932), keyed
 * by host and path: a path on an agent's host (#6956) is another device than
 * the same path on this computer.
 */
const lastSeenDevices = new Map<string, SerialPortDevice>();

/** The map key of `path` on `host` (`undefined` = this computer). */
function deviceKey(path: string, host: string | undefined): string {
  return host === undefined ? path : `${host}\u0000${path}`;
}

/**
 * Remember the devices of a listing, so a port that later goes missing can be
 * matched to the same device under another name. Ports without a USB
 * identity are not remembered. `host` is the agent whose host was listed
 * (#6956); omitted for this computer.
 */
export function rememberSerialDevices(ports: readonly SerialPortDevice[], host?: string): void {
  for (const port of ports) {
    if (port.vendorId && port.productId) lastSeenDevices.set(deviceKey(port.path, host), port);
  }
}

/**
 * The device last seen on `path` of `host` in this session, if any (see
 * {@link rememberSerialDevices}).
 */
export function lastSeenSerialDevice(path: string, host?: string): SerialPortDevice | undefined {
  const twin = macosCalloutTwin(path);
  return (
    lastSeenDevices.get(deviceKey(path, host)) ??
    (twin === undefined ? undefined : lastSeenDevices.get(deviceKey(twin, host)))
  );
}

/** Forget every remembered device (tests). */
export function forgetSerialDevices(): void {
  lastSeenDevices.clear();
}
