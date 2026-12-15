import { useEffect } from "react";
import { BookOpen, Info } from "lucide-react";
import { useAppStore } from "@/store/appStore";
import {
  dismissSerialAdvisory,
  requestSerialAdvisory,
  serialAdvisoryHost,
  useSerialAdvisory,
} from "@/store/serialAdvisoryStore";
import { openHelpUrl } from "@/services/helpActions";
import { SERIAL_TROUBLESHOOTING_URL } from "@/services/helpLinks";
import { Button, ContentOverlay } from "@/components/ui";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t, tf } from "@/i18n/catalog";
import { fireAndForget } from "@/utils/frontendLog";
import { DisconnectStrip } from "./DisconnectStrip";
import "./TerminalDisconnectOverlay.css";

interface SerialAdvisoryStripProps {
  tabId: string;
}

/**
 * The "ModemManager may swallow input" note of a serial tab (#7497).
 *
 * ModemManager opens a freshly plugged USB serial port to look for a modem.
 * It runs as root, so termiHub's exclusive open does not keep it out, and the
 * bytes the device sends while it probes can go to it: the first line typed
 * after a replug gets no echo, with nothing saying why (#7440). When the port
 * opens or reopens on a host where ModemManager runs and udev does not tell it
 * to ignore the port, this note, pinned to the top of the pane like the other
 * session strips, says so and links the serial guide's udev fix. The session runs
 * on. Dismissing it hides it for that port on that host until termiHub
 * restarts. No input is held back: that would hide the cause, not fix it.
 */
export function SerialAdvisoryStrip({ tabId }: SerialAdvisoryStripProps) {
  const sessionId = useAppStore((s) => s.tabContent[tabId]?.sessionId ?? null);
  const host = useAppStore((s) => serialAdvisoryHost(s.tabContent[tabId]?.config));
  const advisory = useSerialAdvisory(sessionId, host);

  useEffect(() => {
    if (host && sessionId) requestSerialAdvisory(sessionId);
  }, [host, sessionId]);

  if (!advisory || !host) return null;

  const detail = tf("terminal.serialAdvisory.detail", {
    host:
      host === "local"
        ? t("terminal.serialAdvisory.hostLocal")
        : t("terminal.serialAdvisory.hostAgent"),
    port: advisory.port,
  });

  return (
    <DisconnectStrip
      variant="serial-advisory"
      tone="neutral"
      onDismiss={() => dismissSerialAdvisory(host, advisory.port)}
      dismissLabel={t("terminal.serialAdvisory.dismiss")}
      testId="serial-advisory-strip"
      dismissTestId="serial-advisory-dismiss-btn"
    >
      <ContentOverlay
        className="terminal-disconnect-overlay__body"
        icon={<Info size={ICON_SIZE.md} className="terminal-disconnect-overlay__icon" />}
        heading={t("terminal.serialAdvisory.heading")}
        subheading={detail}
        announce="polite"
        // The port is live and the user may be typing: keep focus.
        autoFocusPrimaryAction={false}
        actions={
          <Button
            variant="secondary"
            size="sm"
            icon={<BookOpen size={ICON_SIZE.sm} />}
            onClick={() =>
              fireAndForget(
                openHelpUrl(SERIAL_TROUBLESHOOTING_URL),
                "open the serial troubleshooting docs"
              )
            }
            data-testid="serial-advisory-docs-btn"
          >
            {t("terminal.serialAdvisory.showFix")}
          </Button>
        }
      />
    </DisconnectStrip>
  );
}
