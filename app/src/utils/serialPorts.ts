import type { RememberedSerialDevice } from "@/types/generated/RememberedSerialDevice";
import type { SerialPortInfo } from "@/types/generated/SerialPortInfo";
import { useAppStore } from "@/store/appStoreHandle";
import { currentSettingsView } from "@/store/settingsBridge";
import { cancelDebouncedWrite, debounceWrite } from "./debouncedWrites";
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
 * The USB identity last seen on a port (#6969): vendor id, product id and
 * serial number, per host (`host` absent = this computer) and configured
 * path. Kept in `AppSettings.serialDeviceMemory`, newest first, so the
 * "Same device" ranking survives a restart.
 */
export type { RememberedSerialDevice };

/** How many port identities are kept; the least recently seen is dropped. */
export const MAX_REMEMBERED_SERIAL_DEVICES = 64;

/** How long a newly learned identity waits before it is saved. */
export const SERIAL_DEVICE_SAVE_DELAY_MS = 1000;

/** The map key of `path` on `host` (`undefined` = this computer). */
function deviceKey(path: string, host: string | undefined): string {
  return host === undefined ? path : `${host}\u0000${path}`;
}

function entryKey(entry: RememberedSerialDevice): string {
  return deviceKey(entry.path, entry.host);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * The stored list as written: well-formed entries only (identity fields, no
 * descriptions), one per host and path, newest first, at most the cap.
 */
export function sanitizeSerialDeviceMemory(raw: unknown): RememberedSerialDevice[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RememberedSerialDevice[] = [];
  for (const item of raw as unknown[]) {
    if (out.length >= MAX_REMEMBERED_SERIAL_DEVICES) break;
    if (typeof item !== "object" || item === null) continue;
    const { host, path, vendorId, productId, serialNumber } = item as Record<string, unknown>;
    if (!isNonEmptyString(path) || !isNonEmptyString(vendorId) || !isNonEmptyString(productId)) {
      continue;
    }
    const entry: RememberedSerialDevice = { path, vendorId, productId };
    if (isNonEmptyString(host)) entry.host = host;
    if (isNonEmptyString(serialNumber)) entry.serialNumber = serialNumber;
    const key = entryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** The identity of `port` on `host` to remember, or `undefined` without USB ids. */
function identityOf(
  port: SerialPortDevice,
  host: string | undefined
): RememberedSerialDevice | undefined {
  if (!port.vendorId || !port.productId) return undefined;
  const entry: RememberedSerialDevice = {
    path: port.path,
    vendorId: port.vendorId,
    productId: port.productId,
  };
  if (host !== undefined) entry.host = host;
  if (port.serialNumber) entry.serialNumber = port.serialNumber;
  return entry;
}

function sameIdentity(a: RememberedSerialDevice, b: RememberedSerialDevice): boolean {
  return (
    a.vendorId === b.vendorId &&
    a.productId === b.productId &&
    (a.serialNumber ?? "") === (b.serialNumber ?? "")
  );
}

/**
 * The list after a listing of `host` (#6969): each listed port with a USB
 * identity moves to the front with its current identity, ports without one
 * are not remembered, and the least recently seen fall off past the cap.
 */
export function nextSerialDeviceMemory(
  current: readonly RememberedSerialDevice[],
  ports: readonly SerialPortDevice[],
  host?: string
): RememberedSerialDevice[] {
  const fresh: RememberedSerialDevice[] = [];
  const freshKeys = new Set<string>();
  for (const port of ports) {
    const entry = identityOf(port, host);
    if (!entry || freshKeys.has(entryKey(entry))) continue;
    freshKeys.add(entryKey(entry));
    fresh.push(entry);
  }
  const rest = current.filter((e) => !freshKeys.has(entryKey(e)));
  return [...fresh, ...rest].slice(0, MAX_REMEMBERED_SERIAL_DEVICES);
}

/**
 * Identities learned in this session that the settings document may not hold
 * yet, oldest first (a `Map` keeps insertion order). Overlaid on the stored
 * list, so a lookup never waits for the save, and merged into it when saved,
 * so a listing made before the settings loaded does not overwrite them.
 */
const learned = new Map<string, RememberedSerialDevice>();
/**
 * The debounced save's key. Going through {@link debounceWrite} means quitting
 * writes a waiting save at once, and a test's waiting save is dropped when the
 * test ends instead of firing into the next one, its mocks gone.
 */
const SAVE_KEY = "serialDeviceMemory";

function storedSerialDevices(): RememberedSerialDevice[] {
  return sanitizeSerialDeviceMemory(currentSettingsView().serialDeviceMemory);
}

/** The stored list with this session's identities on top, newest first. */
function rememberedSerialDevices(): RememberedSerialDevice[] {
  const session = [...learned.values()].reverse();
  const keys = new Set(session.map(entryKey));
  return [...session, ...storedSerialDevices().filter((e) => !keys.has(entryKey(e)))].slice(
    0,
    MAX_REMEMBERED_SERIAL_DEVICES
  );
}

function sameList(a: readonly RememberedSerialDevice[], b: readonly RememberedSerialDevice[]) {
  return (
    a.length === b.length &&
    a.every((e, i) => entryKey(e) === entryKey(b[i]) && sameIdentity(e, b[i]))
  );
}

function writeSerialDeviceMemory(next: RememberedSerialDevice[]): void {
  const settings = currentSettingsView();
  if (sameList(next, sanitizeSerialDeviceMemory(settings.serialDeviceMemory))) return;
  void useAppStore.getState().updateSettingsWith((s) => ({ ...s, serialDeviceMemory: next }));
}

/** Save the remembered identities now (also what the debounced save runs). */
export function saveSerialDeviceMemory(): void {
  cancelDebouncedWrite(SAVE_KEY);
  writeSerialDeviceMemory(rememberedSerialDevices());
}

function scheduleSave(): void {
  debounceWrite(SAVE_KEY, SERIAL_DEVICE_SAVE_DELAY_MS, saveSerialDeviceMemory);
}

/**
 * Remember the devices of a listing, so a port that later goes missing can be
 * matched to the same device under another name, also after a restart
 * (#6969). Ports without a USB identity are not remembered. `host` is the
 * agent whose host was listed (#6956); omitted for this computer. Only a new
 * or changed identity is saved (debounced); a port seen again just counts as
 * recently seen, which the next save carries along.
 */
export function rememberSerialDevices(ports: readonly SerialPortDevice[], host?: string): void {
  let changed = false;
  for (const port of ports) {
    const entry = identityOf(port, host);
    if (!entry) continue;
    const key = entryKey(entry);
    const known = learned.get(key) ?? findRemembered(storedSerialDevices(), port.path, host, false);
    if (!known || !sameIdentity(known, entry)) changed = true;
    learned.delete(key);
    learned.set(key, entry);
    if (learned.size > MAX_REMEMBERED_SERIAL_DEVICES) {
      learned.delete(learned.keys().next().value as string);
    }
  }
  if (changed) scheduleSave();
}

function findRemembered(
  list: readonly RememberedSerialDevice[],
  path: string,
  host: string | undefined,
  withTwin = true
): RememberedSerialDevice | undefined {
  const twin = withTwin ? macosCalloutTwin(path) : undefined;
  const byKey = (p: string) => list.find((e) => entryKey(e) === deviceKey(p, host));
  return byKey(path) ?? (twin === undefined ? undefined : byKey(twin));
}

/**
 * The device last seen on `path` of `host`, in this session or before the
 * last restart (see {@link rememberSerialDevices}), if any.
 */
export function lastSeenSerialDevice(path: string, host?: string): SerialPortDevice | undefined {
  const entry = findRemembered(rememberedSerialDevices(), path, host);
  if (!entry) return undefined;
  const { host: _host, ...device } = entry;
  return device;
}

/**
 * Forget the identities seen on `host`'s ports (a deleted agent, #6969) and
 * save the list without them.
 */
export function forgetSerialDevicesOfHost(host: string): void {
  for (const [key, entry] of learned) if (entry.host === host) learned.delete(key);
  cancelDebouncedWrite(SAVE_KEY);
  writeSerialDeviceMemory(rememberedSerialDevices().filter((e) => e.host !== host));
}

/** Forget this session's identities and drop an unsaved change (tests). */
export function forgetSerialDevices(): void {
  learned.clear();
  cancelDebouncedWrite(SAVE_KEY);
}
