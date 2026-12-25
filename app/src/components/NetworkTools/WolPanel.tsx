import { useState, useCallback, useEffect, useMemo } from "react";
import { Power, Save, Trash2 } from "lucide-react";
import {
  Button,
  Tooltip,
  toast,
  ConfirmDialog,
  Field,
  Input,
  NumberInput,
  EmptyState,
  InlineStatus,
} from "@/components/ui";
import { useAutofocusSelect } from "@/hooks/useAutofocusSelect";
import {
  networkWolSend,
  networkWolDevicesList,
  networkWolDeviceSave,
  networkWolDeviceDelete,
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
import { showUndoToast } from "@/utils/undoableDelete";
import { tf } from "@/i18n/catalog";
import { newId } from "@/services/transport/ids";

import { ICON_SIZE } from "@/components/ui/iconSize";
import { NetworkPanelHeader } from "./NetworkPanelHeader";
import { useEditedFieldError } from "./useEditedFieldError";
import { useRunLocationReady } from "./useRunLocationReady";
import { useReportNetworkRunState } from "./networkToolRunState";
import { quoteName } from "@/utils/joinWords";
import { useAppStore } from "@/store/appStore";
import { NETWORK_TOOL_ICON } from "./networkToolIcon";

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
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveHost, setSaveHost] = useState("");

  const canSaveDevice = saveName.trim().length > 0 && !macError;

  const loadDevices = useCallback(async () => {
    try {
      const devices = await networkWolDevicesList();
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
        setError(errorMessage(err));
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
    setSaveName("");
    setSaveHost(savedHostFor(savedDevices, mac) ?? "");
    setSaveModalOpen(true);
  }, [fieldsValid, savedDevices, mac]);

  const handleConfirmSave = useCallback(async () => {
    const name = saveName.trim();
    if (!name || macError) return;
    const host = saveHost.trim();
    try {
      await networkWolDeviceSave({
        id: newId("wol"),
        name,
        mac,
        broadcast,
        port: Number(port),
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
  }, [saveName, saveHost, macError, mac, broadcast, port, loadDevices]);

  /** Delete a saved device with Undo (#6831): Undo saves it back as it was. */
  const handleDeleteDevice = useCallback(
    async (device: WolDevice) => {
      try {
        await networkWolDeviceDelete(device.id);
        await loadDevices();
        showUndoToast(tf("wol.deleted", { name: device.name }), {
          testId: "wol-delete-undo-toast",
          onUndo: () => {
            networkWolDeviceSave(device)
              .then(loadDevices)
              .catch((err) => toast.failure({ title: "Couldn't undo the delete", reason: err }));
          },
        });
      } catch (err) {
        setError(errorMessage(err));
        frontendLog("wol_panel", `WoL device delete failed: ${errorMessage(err)}`);
        toast.failure({ title: `Couldn't delete ${quoteName(device.name)}`, reason: err });
      }
    },
    [loadDevices]
  );

  // A saved device's Wake says why it is unavailable (#8337).
  const wakeTip = runPlace.block ? `${runPlace.block.heading} ${runPlace.block.reason}` : "Wake";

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
      {savedDevices.length === 0 && (
        <EmptyState variant="panel" title="No saved devices" data-testid="wol-devices-empty" />
      )}
      {savedDevices.map((device) => (
        <div key={device.id} className="wol-device-row">
          <span className="wol-device-row__name">{device.name}</span>
          <span className="wol-device-row__mac">{device.mac}</span>
          {device.host && <span className="wol-device-row__host">{device.host}</span>}
          <Tooltip content={wakeTip} side="top">
            <Button
              variant="ghost"
              size="sm"
              icon={<Power size={ICON_SIZE.xs} />}
              onClick={() => handleWakeDevice(device)}
              {...runPlace.startProps}
              aria-label={`Wake ${device.name}`}
            />
          </Tooltip>
          <Tooltip content="Delete" side="top">
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={ICON_SIZE.xs} />}
              onClick={() => handleDeleteDevice(device)}
              aria-label={`Delete ${device.name}`}
            />
          </Tooltip>
        </div>
      ))}

      <Button
        variant="secondary"
        size="sm"
        icon={<Save size={ICON_SIZE.xs} />}
        onClick={openSaveModal}
        disabled={!fieldsValid}
        data-testid="wol-save-device"
        style={{ alignSelf: "flex-start" }}
      >
        Save current
      </Button>

      <ConfirmDialog
        open={saveModalOpen}
        title="Save Wake-on-LAN device"
        icon={<Save size={ICON_SIZE.md} />}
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
        <Field label="MAC address" htmlFor="wol-save-mac" error={macError ?? undefined}>
          <Input id="wol-save-mac" value={mac} readOnly data-testid="wol-save-mac" />
        </Field>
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
