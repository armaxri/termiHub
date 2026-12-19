/**
 * Gallery of long paths, hosts and URLs in narrow places (#6392): the real
 * agent reason line, a plugin's declared folders, a service with a long
 * joined name and a service whose reason holds a URL, at the minimum sidebar
 * width and a little wider, in the theme named by `?theme=`. Since #6406 also
 * a script step's source path and a tunnel diagram's host titles, and, with
 * `?dialog=recording` or `?dialog=spawn`, one open dialog holding a long path
 * (the recording preview, the spawn picker's folder). Since #6416 also a file
 * server's transfer in flight, its path joined by `_`. The service cells are
 * sidebar rows: since #8137 they keep one line (the name cut, the reason in
 * the tooltip), and the spec checks that they do. Audited and
 * screenshotted by tests/visual/tokenWrapping.spec.ts, which checks that every
 * line ends at a space or a joint (`/ \ - _ . : @`), never inside a word.
 */

import React from "react";
import ReactDOM from "react-dom/client";

import "../../../app/src/styles/global.css";
import "../../../app/src/components/Sidebar/ConnectionList.css";
import "../../../app/src/components/Plugins/Plugins.css";
import "../../../app/src/components/AutomationEditor/AutomationEditor.css";
import { applyTheme } from "../../../app/src/themes/engine";
import { TooltipProvider } from "../../../app/src/components/ui";
import { AgentReasonLine } from "../../../app/src/components/Sidebar/AgentReasonLine";
import { agentFailureReason } from "../../../app/src/components/Sidebar/agentFailureReason";
import { PluginFilesystemPaths } from "../../../app/src/components/Plugins/PluginFilesystemPaths";
import { ServiceListItem } from "../../../app/src/components/ServiceListItem/ServiceListItem";
import { ScriptSourceField } from "../../../app/src/components/AutomationEditor/ScriptSourceField";
import { TunnelDiagram } from "../../../app/src/components/TunnelEditor/TunnelDiagram";
import { RecordingSaveDialog } from "../../../app/src/components/Recording/RecordingSaveDialog";
import { SpawnPicker } from "../../../app/src/components/Spawn/SpawnPicker";
import { CurrentTransfers } from "../../../app/src/components/ServiceActivity/CurrentTransfers";
import { classifyAgentError } from "../../../app/src/utils/classifyAgentError";
import { tunnelModel, type ServiceModel } from "../../../app/src/utils/serviceModel";
import type { TunnelConfig } from "../../../app/src/types/tunnel";

const THEMES = ["dark", "light"];
const requested = new URLSearchParams(location.search).get("theme") ?? "dark";
const theme = THEMES.includes(requested) ? requested : "dark";
applyTheme(theme);

/** The minimum sidebar width (`--sidebar-min-width`) and the default one. */
const WIDTHS = [200, 260];

/** A host that must stay on one line (`data-whole`). */
const AGENT_HOST = "agent-down.example.com";
const LONG_HOST = "build-server-behind-the-bastion.eu-central-1.internal.example.com";
const PLUGIN_PATHS = [
  "/var/log/kube-exec-with-a-long-folder-name/archive/current",
  "${HOME}/.config/termihub/plugins/kubeexec",
];
/** What a file server adds to its row tooltip (#8199). */
const SERVICE_KIND = { type: "HTTP", listen: "http://localhost:8080" };
const SERVICE_NAME = "nightly_backup_replica_eucentral_readonly-tunnel";
const SERVICE_URL = "https://downloads.example.com/releases/termihub/manifest_latest.json";

/** A script file deep in a project, its segments too long for a 200px line. */
const SCRIPT_PATH =
  "/Users/someone/projects/infrastructure_automation/deployment_scripts/rollout_production_cluster.sh";
/** A tunnel through a bastion named by its host, from a named agent. */
const BASTION = "bastion_jumphost.eu-central-1.production.example.com";
const TUNNEL_AGENT = "build_server_frankfurt.internal.example.com";
/** What a recording typed: a path whose file name, joined by `_`, outruns the line. */
const RECORDED_LINE =
  "tail -f /var/log/payment_gateway_reconciliation_worker_production_eu_central_primary.log";
/** The folder the spawn picker opens a session in: one segment, joined by `_`. */
const SPAWN_FOLDER =
  "/Users/someone/infrastructure_automation_kubernetes_manifests_payment_gateway_eu_central";

/** A file a device is downloading from the file server, its segments joined by `_`. */
const TRANSFER_PATH =
  "/srv/firmware_images/payment_terminal_release_candidate_eu_central/bootloader_signed_production.bin";

const noop = () => {};

function service(name: string, reason?: string): ServiceModel {
  const model = tunnelModel(
    {
      id: name,
      name,
      sshConnectionId: "ssh",
      autoStart: false,
      reconnectOnDisconnect: false,
      tunnelType: {
        type: "local",
        config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
      },
    } as TunnelConfig,
    undefined,
    { agents: [], connections: [] }
  );
  return reason ? { ...model, reason } : model;
}

/** One cell: what it shows, and the text that must never wrap (if any). */
interface Cell {
  id: string;
  title: string;
  whole?: string;
  hanging?: boolean;
  /**
   * A sidebar row (#8137): one line at every width, its name cut by the shared
   * cut and whole in its tooltip. It must not wrap, and nothing may run past it.
   */
  oneLine?: boolean;
  /** The box widths it is shown at; {@link WIDTHS} when absent. */
  widths?: number[];
  render: () => React.ReactNode;
}

const CELLS: Cell[] = [
  {
    id: "agent-reason",
    title: "Agent reason",
    whole: AGENT_HOST,
    render: () => (
      <AgentReasonLine
        agentId="a"
        reason={agentFailureReason(classifyAgentError("[thub-code:unreachable] x"), AGENT_HOST)}
        onStep={noop}
      />
    ),
  },
  {
    id: "agent-reason-long-host",
    title: "Agent reason, long host",
    whole: LONG_HOST,
    render: () => (
      <AgentReasonLine
        agentId="b"
        reason={agentFailureReason(classifyAgentError("[thub-code:auth_failed] x"), LONG_HOST)}
        onStep={noop}
      />
    ),
  },
  {
    id: "plugin-paths",
    title: "Plugin folders",
    hanging: true,
    render: () => (
      <div className="plugin-install__perm">
        <div>
          <span className="plugin-install__perm-name">Files</span>
          <PluginFilesystemPaths
            paths={PLUGIN_PATHS}
            resolved={[
              {
                declared: PLUGIN_PATHS[1],
                resolved: "/Users/someone/.config/termihub/plugins/kubeexec",
              },
            ]}
          />
        </div>
      </div>
    ),
  },
  {
    id: "service-name",
    title: "Service, long name",
    oneLine: true,
    render: () => (
      <ServiceListItem model={service(SERVICE_NAME)} tooltip={SERVICE_KIND} onAction={noop} />
    ),
  },
  {
    id: "service-url",
    title: "Service, URL in its reason",
    oneLine: true,
    render: () => (
      <ServiceListItem
        model={service("docs", `Could not fetch ${SERVICE_URL}`)}
        tooltip={SERVICE_KIND}
        onAction={noop}
      />
    ),
  },
  {
    id: "script-source",
    title: "Script step, source file",
    render: () => (
      <ScriptSourceField
        path="steps.0"
        stepNumber={1}
        sourcePath={SCRIPT_PATH}
        onPick={noop}
        onDetach={noop}
      />
    ),
  },
  {
    id: "tunnel-hosts",
    title: "Tunnel diagram, host names",
    // The service editor's narrowest body, and a little wider.
    widths: [440, 560],
    render: () => (
      <TunnelDiagram
        tunnelType={{
          type: "local",
          config: { localHost: "127.0.0.1", localPort: 15432, remoteHost: "db", remotePort: 5432 },
        }}
        agentName={TUNNEL_AGENT}
        serverName={BASTION}
      />
    ),
  },
  {
    id: "server-transfer",
    title: "File server, transfer in flight",
    render: () => (
      <div className="server-activity">
        <CurrentTransfers
          serverId="files"
          transfers={[
            {
              id: 1,
              method: "GET",
              client: "10.0.0.7",
              path: TRANSFER_PATH,
              bytes: 3_145_728,
              startedAt: "",
            },
          ]}
        />
      </div>
    ),
  },
];

/** One open dialog holding a long path (`?dialog=`), in a minimum-size window. */
const DIALOGS: Record<string, () => React.ReactNode> = {
  recording: () => (
    <RecordingSaveDialog
      take={{
        id: "take",
        tabTitle: "bash",
        ended: "stopped",
        forEditor: false,
        chunks: [{ data: `${RECORDED_LINE}\r`, delayMs: 0 }],
        secrets: [],
        durationMs: 1000,
      }}
      automations={[]}
      startHeld={false}
      onKeep={noop}
      onDiscard={noop}
      onSave={async () => {}}
    />
  ),
  spawn: () => <SpawnPicker open location={SPAWN_FOLDER} onConfirm={noop} onCancel={noop} />,
};
const dialog = new URLSearchParams(location.search).get("dialog");

const GALLERY_CSS = `
  body { font-family: var(--font-family); color: var(--text-primary); background: var(--bg-primary); }
  .twg { display: grid; grid-template-columns: repeat(${WIDTHS.length}, max-content); gap: 20px 32px; padding: 20px; width: max-content; background: var(--bg-primary); }
  .twg-cell { margin: 0; }
  .twg-caption { font-size: 12px; color: var(--text-secondary); margin: 0 0 6px; }
  .twg-box { background: var(--sidebar-bg); padding: 4px 0; }
`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <style>{GALLERY_CSS}</style>
    <TooltipProvider>
      <div className="twg" data-testid="token-wrapping-gallery" data-theme={theme}>
        {CELLS.flatMap((cell) =>
          (cell.widths ?? WIDTHS).map((width, i) => (
            <figure
              key={`${cell.id}-${width}`}
              className="twg-cell"
              data-testid={`twg-cell-${cell.id}-${width}`}
              data-whole={cell.whole}
              data-hanging={cell.hanging ? "" : undefined}
              data-one-line={cell.oneLine ? "" : undefined}
              data-narrow={i === 0 ? "" : undefined}
            >
              <figcaption className="twg-caption">
                {cell.title} · {width}px
              </figcaption>
              <div className="twg-box" data-twg-box style={{ width }}>
                {cell.render()}
              </div>
            </figure>
          ))
        )}
      </div>
      {dialog !== null && DIALOGS[dialog]?.()}
    </TooltipProvider>
  </React.StrictMode>
);
