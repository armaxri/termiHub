import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Pencil, Power, Save } from "lucide-react";
import {
  Button,
  toast,
  ConfirmDialog,
  Field,
  Input,
  NumberInput,
  InlineStatus,
} from "@/components/ui";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import {
  networkWolSend,
  networkWolDevicesList,
  networkWolDeviceSave,
  networkWolDeviceDelete,
  networkWolDeviceReorder,
} from "@/services/networkApi";
import type {
  DiagnosticStatus,
  NetworkRunStatus,
  NetworkToolRun,
  WolDevice,
} from "@/types/network";
import { NetworkToolHistory } from "./NetworkToolHistory";
import { NetworkToolError } from "./NetworkToolError";
import { paramNumber, paramString, recordToolRun, useRerunAfterUpdate } from "./runHistory";
import { validatePort, validateHost, validateMac } from "@/utils/fieldValidation";
import { errorMessage } from "@/utils/errorMessage";
import { frontendLog } from "@/utils/frontendLog";
import { reorderAndPersist } from "@/store/listReorder";
import { newId } from "@/services/transport/ids";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
import { useRunLocationReady } from "./useRunLocationReady";
import { useReportNetworkRunState } from "./networkToolRunState";
import { quoteName } from "@/utils/joinWords";
import { useAppStore } from "@/store/appStore";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";
import { WolDeviceList } from "./WolDeviceList";

/**
 * Wake-on-LAN gets no answer, so a send only means the packet left (#8818):
 * the result says so, in a neutral tone, and never that the device woke.
 */
export const WOL_NO_REPLY_NOTE =
  "Wake-on-LAN gets no reply, so the device may take a minute to start.";

/** The line shown after a send to `target` (a MAC or a saved device's name). */
export function wolSentMessage(target: string): string {
  return `Packet sent to ${target}. ${WOL_NO_REPLY_NOTE}`;
}

/** A MAC in one canonical form, so `aa-bb-…` matches a saved `AA:BB:…`. */
function canonicalMac(mac: string): string {
  return mac.trim().toUpperCase().replace(/-/g, ":");
}

/** The saved host of the device with `mac`, when one has a host (#8818). */
function savedHostFor(devices: WolDevice[], mac: string): string | undefined {
  const key = canonicalMac(mac);
  return devices.find((d) => canonicalMac(d.mac) === key && d.host?.trim())?.host?.trim();
}

/** The "Ping <host>" next step after a send (#8818). */
function pingLabel(host: string): string {
  return `Ping ${host}`;
}
const PingIcon = NETWORK_TOOL_ICON.ping;

/** The ids of `devices` with `copyId` moved right after `originalId`. */
export function orderWithCopyAfter(
  devices: readonly WolDevice[],
  originalId: string,
  copyId: string
): string[] {
  const ids = devices.map((d) => d.id).filter((id) => id !== copyId);
  const at = ids.indexOf(originalId);
  if (at < 0) return [...ids, copyId];
  return [...ids.slice(0, at + 1), copyId, ...ids.slice(at + 1)];
}

/** Wake-on-LAN diagnostic tab content. */
export function WolPanel() {
  const [mac, setMac] = useState("");
  const [broadcast, setBroadcast] = useState("255.255.255.255");
  const [port, setPort] = useState<number | "">(9);

  const macRef = useAutofocusSelect<HTMLInputElement>();

  const macError = useMemo(() => validateMac(mac), [mac]);
  // Shown only once the user edits the field, never on a fresh or restored tab (#8113).
  const { shown: macShown, markEdited: markMacEdited } = useEditedFieldError(macError);
  const portError = validatePort(port);
  const broadcastError = validateHost(broadcast, "Broadcast address");
  const fieldsValid = !macError && !portError && !broadcastError;
  // Why "Save current" is off (#9739): the MAC first, then the device's address.
  const saveBlocked = macError
    ? "Enter a valid MAC address first"
    : broadcastError || portError
      ? "Enter a valid broadcast address and port first"
      : null;
  // Where it runs must be able to send the packet (#8337).
  const runPlace = useRunLocationReady("wol");
  const canSend = fieldsValid && runPlace.ready;
  const [savedDevices, setSavedDevices] = useState<WolDevice[]>([]);
  // The last send's line, and the host to ping next when the device has one (#8818).
  const [sent, setSent] = useState<{ message: string; host?: string } | null>(null);
  const openTool = useAppStore((s) => s.openNetworkDiagnosticTab);
  const [error, setError] = useState<string | null>(null);
  // A send's run state, shown on the tab like every network tool's (#8438).
  const [status, setStatus] = useState<DiagnosticStatus>("idle");
  useReportNetworkRunState(status);
  // The save dialog: a new device from the form, or a saved one to edit (#9686).
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [editing, setEditing] = useState<WolDevice | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saveHost, setSaveHost] = useState("");
  const [saveMac, setSaveMac] = useState("");
  const [saveBroadcast, setSaveBroadcast] = useState("");
  const [savePort, setSavePort] = useState<number | "">(9);
  const saveMacError = validateMac(saveMac);
  const savePortError = editing ? validatePort(savePort) : null;
  const saveBroadcastError = editing ? validateHost(saveBroadcast, "Broadcast address") : null;

  const canSaveDevice =
    saveName.trim().length > 0 && !saveMacError && !savePortError && !saveBroadcastError;

  // The stored order, read by the shared reorder (#9686).
  const devicesRef = useRef<WolDevice[]>(savedDevices);
  devicesRef.current = savedDevices;

  const loadDevices = useCallback(async () => {
    try {
      const devices = await networkWolDevicesList();
      devicesRef.current = devices;
      setSavedDevices(devices);
    } catch (err) {
      frontendLog("wol_panel", `Failed to load WoL devices: ${errorMessage(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const handleSend = useCallback(async () => {
    const startedAt = new Date().toISOString();
    if (!canSend) return;
    setError(null);
    setSent(null);
    setStatus("running");
    try {
      await networkWolSend(mac, broadcast, Number(port));
      setSent({ message: wolSentMessage(mac), host: savedHostFor(savedDevices, mac) });
      setStatus("completed");
      recordWol(startedAt, mac, broadcast, Number(port), "completed");
    } catch (err) {
      setError(errorMessage(err));
      setStatus("error");
      recordWol(startedAt, mac, broadcast, Number(port), "error", errorMessage(err));
      frontendLog("wol_panel", `WoL send failed: ${errorMessage(err)}`);
      throw err; // keep the async Button in its error path (no false success flash)
    }
  }, [mac, broadcast, port, canSend, savedDevices]);

  const placeReady = runPlace.ready;
  const handleWakeDevice = useCallback(
    async (device: WolDevice) => {
      if (!placeReady) return;
      const startedAt = new Date().toISOString();
      // A row Wake reports only through its toast (#9738). The form's notices
      // describe an older send, so the newest action clears them, and a
      // failure here never names or marks a form field it didn't send.
      setError(null);
      setSent(null);
      setStatus("running");
      try {
        await networkWolSend(device.mac, device.broadcast, device.port);
        setStatus("completed");
        recordWol(startedAt, device.mac, device.broadcast, device.port, "completed");
        const host = device.host?.trim();
        // toast-policy: no-in-place-surface — the packet went to another machine.
        // Neutral, not success: Wake-on-LAN gets no reply (#8818).
        toast.info(`Packet sent to ${device.name}`, {
          description: WOL_NO_REPLY_NOTE,
          action: host
            ? {
                label: pingLabel(host),
                onClick: () => openTool("ping", host),
                testId: "wol-wake-ping",
              }
            : undefined,
        });
      } catch (err) {
        setStatus("error");
        recordWol(startedAt, device.mac, device.broadcast, device.port, "error", errorMessage(err));
        frontendLog("wol_panel", `WoL wake failed: ${errorMessage(err)}`);
        toast.failure({
          title: `Couldn't wake ${quoteName(device.name)}`,
          reason: err,
          retry: () => void handleWakeDevice(device),
        });
      }
    },
    [placeReady, openTool]
  );

  const requestRerun = useRerunAfterUpdate(handleSend);
  const handleRerun = useCallback(
    (past: NetworkToolRun) => {
      setMac(paramString(past, "mac"));
      setBroadcast(paramString(past, "broadcast"));
      setPort(paramNumber(past, "port"));
      requestRerun();
    },
    [requestRerun]
  );

  // Saving a device does not send anything: it needs only valid fields.
  const openSaveModal = useCallback(() => {
    if (!fieldsValid) return;
    setEditing(null);
    setSaveName("");
    setSaveHost(savedHostFor(savedDevices, mac) ?? "");
    setSaveMac(mac);
    setSaveBroadcast(broadcast);
    setSavePort(port);
    setSaveModalOpen(true);
  }, [fieldsValid, savedDevices, mac, broadcast, port]);

  /** Edit…: the save dialog with the saved device in it (#9686). */
  const openEditModal = useCallback((device: WolDevice) => {
    setEditing(device);
    setSaveName(device.name);
    setSaveHost(device.host ?? "");
    setSaveMac(device.mac);
    setSaveBroadcast(device.broadcast);
    setSavePort(device.port);
    setSaveModalOpen(true);
  }, []);

  const handleConfirmSave = useCallback(async () => {
    const name = saveName.trim();
    if (!canSaveDevice) return;
    const host = saveHost.trim();
    const { host: _oldHost, ...kept } = editing ?? { host: undefined };
    try {
      await networkWolDeviceSave({
        ...kept,
        id: editing?.id ?? newId("wol"),
        name,
        mac: saveMac,
        broadcast: saveBroadcast,
        port: Number(savePort),
        ...(host ? { host } : {}),
      });
      await loadDevices();
      setSaveModalOpen(false);
    } catch (err) {
      setError(errorMessage(err));
      frontendLog("wol_panel", `WoL device save failed: ${errorMessage(err)}`);
      toast.failure({ title: "Couldn't save device", reason: err });
      throw err; // keep the async Button in its error path (no success flash)
    }
  }, [saveName, saveHost, canSaveDevice, editing, saveMac, saveBroadcast, savePort, loadDevices]);

  /** Rename a saved device in place (F2, the menu's Rename; #9686). */
  const handleRenameDevice = useCallback(
    async (device: WolDevice, name: string) => {
      try {
        await networkWolDeviceSave({ ...device, name });
        await loadDevices();
      } catch (err) {
        frontendLog("wol_panel", `WoL device rename failed: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't rename ${quoteName(device.name)}`, reason: err });
      }
    },
    [loadDevices]
  );

  /** Duplicate: a copy named "Copy of …", right after its original (#9686). */
  const handleDuplicateDevice = useCallback(
    async (device: WolDevice) => {
      const copy: WolDevice = { ...device, id: newId("wol"), name: `Copy of ${device.name}` };
      try {
        await networkWolDeviceSave(copy);
        await networkWolDeviceReorder(orderWithCopyAfter(devicesRef.current, device.id, copy.id));
      } catch (err) {
        frontendLog("wol_panel", `WoL device duplicate failed: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't duplicate ${quoteName(device.name)}`, reason: err });
      }
      // The copy's row is the confirmation (#5859).
      await loadDevices();
    },
    [loadDevices]
  );

  /** Remove a deleted device once its Undo window has ended (#7909). */
  const commitDeleteDevice = useCallback(
    async (device: WolDevice) => {
      await networkWolDeviceDelete(device.id);
      await loadDevices();
    },
    [loadDevices]
  );

  /** Move a device in the user's order: shown at once, then stored (#7906). */
  const reorderDevices = useCallback(
    (oldIndex: number, newIndex: number) =>
      reorderAndPersist<WolDevice>(
        {
          current: () => devicesRef.current,
          apply: (items) => {
            devicesRef.current = items;
            setSavedDevices(items);
          },
          persist: networkWolDeviceReorder,
          thing: "device",
        },
        { oldIndex, newIndex }
      ),
    []
  );

  // A saved device's Wake says why it is unavailable (#8337).
  const wakeBlocked = runPlace.block ? `${runPlace.block.heading} ${runPlace.block.reason}` : null;

  return (
    <form className="network-panel" data-testid="wol-panel">
      <NetworkPanelHeader title="Wake-on-LAN" />

      <div className="network-panel__form">
        <Field
          className="network-panel__field"
          label="MAC address"
          htmlFor="wol-mac"
          error={macShown ?? undefined}
        >
          <Input
            ref={macRef}
            id="wol-mac"
            value={mac}
            onChange={(e) => {
              setMac(e.target.value);
              markMacEdited();
            }}
            placeholder="AA:BB:CC:DD:EE:FF"
            error={!!macShown}
            data-testid="wol-mac"
          />
        </Field>
        <Field
          className="network-panel__field"
          label="Broadcast"
          htmlFor="wol-broadcast"
          error={broadcastError ?? undefined}
        >
          <Input
            id="wol-broadcast"
            value={broadcast}
            onChange={(e) => setBroadcast(e.target.value)}
            error={!!broadcastError}
            data-testid="wol-broadcast"
          />
        </Field>
        <Field
          className="network-panel__field network-panel__field--small"
          label="Port"
          htmlFor="wol-port"
          error={portError ?? undefined}
        >
          <NumberInput
            id="wol-port"
            value={port}
            onValueChange={setPort}
            error={!!portError}
            data-testid="wol-port"
          />
        </Field>
        <div className="network-panel__actions network-panel__actions--run">
          <Button
            variant="primary"
            size="sm"
            icon={<Power size={ICON_SIZE.sm} />}
            pendingLabel="Sending…"
            errorToast={false}
            successFlash={false}
            type="submit"
            disabled={!fieldsValid}
            {...runPlace.startProps}
            onClick={handleSend}
            data-testid="wol-send"
          >
            Send
          </Button>
        </div>
      </div>

      {sent && (
        <div className="wol-sent">
          <InlineStatus kind="info" message={sent.message} testId="wol-sent" />
          {sent.host && (
            <Button
              variant="secondary"
              size="sm"
              icon={<PingIcon size={ICON_SIZE.sm} aria-hidden="true" />}
              onClick={() => openTool("ping", sent.host)}
              data-testid="wol-sent-ping"
            >
              {pingLabel(sent.host)}
            </Button>
          )}
        </div>
      )}
      {error && <NetworkToolError error={error} tool="wol" />}

      {/* Saved Devices */}
      <div className="ui-section-label network-panel__section-title">Saved devices</div>
      <WolDeviceList
        devices={savedDevices}
        onWake={(device) => void handleWakeDevice(device)}
        wakeBlocked={wakeBlocked}
        onEdit={openEditModal}
        onRename={handleRenameDevice}
        onDuplicate={(device) => void handleDuplicateDevice(device)}
        commitDelete={commitDeleteDevice}
        reorder={reorderDevices}
        onSaveCurrent={openSaveModal}
        saveBlocked={saveBlocked}
      />

      <ConfirmDialog
        open={saveModalOpen}
        title={editing ? "Edit Wake-on-LAN device" : "Save Wake-on-LAN device"}
        icon={editing ? <Pencil size={ICON_SIZE.md} /> : <Save size={ICON_SIZE.md} />}
        confirmLabel="Save"
        confirmVariant="primary"
        confirmDisabled={!canSaveDevice}
        confirmErrorToast={false}
        onConfirm={handleConfirmSave}
        onCancel={() => setSaveModalOpen(false)}
        data-testid="wol-save-modal"
      >
        <Field label="Device name" htmlFor="wol-save-name">
          <Input
            id="wol-save-name"
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            placeholder="e.g. Office NAS"
            autoFocus
            data-testid="wol-save-name"
          />
        </Field>
        <Field label="MAC address" htmlFor="wol-save-mac" error={saveMacError ?? undefined}>
          <Input
            id="wol-save-mac"
            value={saveMac}
            // A new device takes the form's MAC; a saved one's can change.
            readOnly={!editing}
            onChange={(e) => setSaveMac(e.target.value)}
            error={!!saveMacError}
            data-testid="wol-save-mac"
          />
        </Field>
        {editing && (
          <>
            <Field
              label="Broadcast"
              htmlFor="wol-save-broadcast"
              error={saveBroadcastError ?? undefined}
            >
              <Input
                id="wol-save-broadcast"
                value={saveBroadcast}
                onChange={(e) => setSaveBroadcast(e.target.value)}
                error={!!saveBroadcastError}
                data-testid="wol-save-broadcast"
              />
            </Field>
            <Field label="Port" htmlFor="wol-save-port" error={savePortError ?? undefined}>
              <NumberInput
                id="wol-save-port"
                value={savePort}
                onValueChange={setSavePort}
                error={!!savePortError}
                data-testid="wol-save-port"
              />
            </Field>
          </>
        )}
        <Field
          label="Host (optional)"
          htmlFor="wol-save-host"
          hint="Name or address to ping after a wake, to check that the device started."
        >
          <Input
            id="wol-save-host"
            value={saveHost}
            onChange={(e) => setSaveHost(e.target.value)}
            placeholder="e.g. nas.local"
            data-testid="wol-save-host"
          />
        </Field>
      </ConfirmDialog>

      <NetworkToolHistory tool="wol" onRerun={handleRerun} />
    </form>
  );
}

/** Record one magic-packet send to the local run history. */
function recordWol(
  startedAt: string,
  mac: string,
  broadcast: string,
  port: number,
  status: NetworkRunStatus,
  error?: string
): void {
  void recordToolRun({
    tool: "wol",
    status,
    startedAt,
    params: { mac, broadcast, port },
    summary:
      status === "completed" ? `Magic packet sent to ${mac}` : `Magic packet to ${mac} failed`,
    error,
  });
}
