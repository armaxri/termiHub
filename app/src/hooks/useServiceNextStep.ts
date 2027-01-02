import { useCallback } from "react";
import { toast } from "@/components/ui";
import { useConnectAgent } from "@/hooks/useConnectAgent";
import { useConnectSavedConnection } from "@/hooks/useConnectSavedConnection";
import { useProjectedConnections } from "@/store/useProjectedConnections";
import { checkEmbeddedServers, keepEmbeddedServerRunning } from "@/services/embeddedServerApi";
import { useAppStore } from "@/store/appStore";
import type { ServiceKind, ServiceModel, ServiceNextStep } from "@/utils/serviceModel";
import type { EditorField } from "@/components/ServiceEditor/editorView";
import { clearServiceFailure, showServiceFailure } from "@/store/serviceFailureToasts";
import { quoteName } from "@/utils/joinWords";
import { readConfigString } from "@/utils/connectionConfigFields";
import { thenStartService, unlockThenStartService } from "@/utils/unlockThenStartService";

/** What a next step needs that only the place showing it knows. */
export interface NextStepTargets {
  /** Open its settings, at `field` when a step is about one part (#10161). */
  edit: (id: string, field?: EditorField) => void;
  /** Listen on another port of this computer, and start. */
  listenOn: (id: string, port: number) => void | Promise<void>;
  /** A tunnel's SSH connection, for "Edit connection". */
  sshConnectionId?: string;
  /** Restart it, as its Restart action does, to apply saved changes (#6774). */
  restart?: (id: string) => void | Promise<void>;
}

/** The service a start is of, so its failure toast is keyed to it (#6248). */
export interface ToldService {
  kind: ServiceKind;
  id: string;
}

/**
 * Tell the user what failed, and keep it failed for the button. A start of
 * `service` replaces that service's last failure toast; its failure is not
 * toasted while its row or Activity shows it, and its toast ends once it runs.
 */
export async function told(
  what: string,
  name: string,
  work: void | Promise<void>,
  service?: ToldService
) {
  if (service) clearServiceFailure(service.kind, service.id);
  try {
    await work;
  } catch (err) {
    const title = `Couldn't ${what} ${quoteName(name)}`;
    if (service) {
      showServiceFailure(useAppStore.getState(), service.kind, service.id, title, {
        reason: err,
      });
    } else {
      toast.failure({ title, reason: err });
    }
    throw err;
  }
}

/**
 * Start a service as its row's Start does: a tunnel through its store action,
 * a file server with its failure told on its row (#9318 restarts after unlock).
 */
export function startService({ kind, id, name }: Pick<StepService, "id" | "kind" | "name">) {
  const store = useAppStore.getState();
  if (kind === "tunnel") return store.startTunnel(id);
  return told("start", name, store.startEmbeddedServer(id), { kind, id });
}

/** The service a step is taken for. */
export type StepService = Pick<ServiceModel, "id" | "kind" | "name"> & {
  where: Pick<ServiceModel["where"], "agentId">;
};

/** Take `step` for `model`, with what only the place showing it knows. */
export type ServiceStepRunner = (
  model: StepService,
  step: ServiceNextStep,
  targets: NextStepTargets
) => void | Promise<void>;

/**
 * What a next step of any service does (#6063): the one implementation behind
 * the buttons beside its reason on its row, in its Activity, in Open
 * connections and in the command palette (#8500).
 */
export function useServiceStepRunner(): ServiceStepRunner {
  const connectAgent = useConnectAgent();
  const openConnectionEditorTab = useAppStore((s) => s.openConnectionEditorTab);
  const checkTunnelsAgain = useAppStore((s) => s.checkTunnelsAgain);
  const keepTunnelRunning = useAppStore((s) => s.keepTunnelRunning);
  const retryTunnelNow = useAppStore((s) => s.retryTunnelNow);
  const startTunnel = useAppStore((s) => s.startTunnel);
  const { connect } = useConnectSavedConnection();
  const { connections } = useProjectedConnections();

  return useCallback(
    (
      { id, kind, name, where }: StepService,
      step: ServiceNextStep,
      { edit, listenOn, sshConnectionId, restart }: NextStepTargets
    ): void | Promise<void> => {
      const server = kind === "fileServer";
      const agentId = where.agentId;
      switch (step.id) {
        case "usePort":
          if (step.port === undefined) return;
          return server
            ? told("start", name, listenOn(id, step.port), { kind, id })
            : listenOn(id, step.port);
        case "connectAgent":
          if (agentId === undefined) return;
          // Whether it connected shows on the agent's row; the step needs no answer.
          if (!step.thenStart) return connectAgent(agentId).then(() => undefined);
          // Its wait is over: start it once connected, as Unlock does (#9819).
          return thenStartService(
            { kind, id },
            "agent connected",
            () => connectAgent(agentId),
            () => startService({ kind, id, name })
          ).then(() => undefined);
        // Name the service in the dialog and start it once unlocked (#9318).
        case "unlock": {
          const ssh = connections.find((c) => c.id === sshConnectionId);
          const key = ssh && readConfigString(ssh.config, "authMethod") === "key";
          const secret = !server && key ? "passphrase" : "password";
          return unlockThenStartService({ kind, id, name, secret }, () =>
            startService({ kind, id, name })
          ).then(() => undefined);
        }
        case "checkAgain":
          return server ? told("check", name, checkEmbeddedServers()) : checkTunnelsAgain();
        case "keepRunning":
          return server
            ? told("keep running", name, keepEmbeddedServerRunning(id))
            : keepTunnelRunning(id);
        case "edit":
        case "chooseMachine":
        case "chooseConnection":
        case "chooseFolder":
          return edit(id);
        // Its settings at the group that fixes it (#10161).
        case "chooseWho":
          return edit(id, "who");
        // A start asks about the host key again, with the key to compare.
        case "reviewKey":
          return server ? undefined : startTunnel(id);
        case "openTerminal": {
          const connection = connections.find((c) => c.id === sshConnectionId);
          return connection ? connect(connection).then(() => undefined) : undefined;
        }
        case "letReach":
          // Only a file server for devices is there for others alone.
          return server ? edit(id) : undefined;
        case "editConnection":
          return sshConnectionId === undefined
            ? undefined
            : openConnectionEditorTab(sshConnectionId);
        case "retryNow":
          return server ? undefined : retryTunnelNow(id);
        case "restart":
          return restart?.(id);
      }
    },
    [
      connectAgent,
      checkTunnelsAgain,
      keepTunnelRunning,
      retryTunnelNow,
      openConnectionEditorTab,
      startTunnel,
      connect,
      connections,
    ]
  );
}

/**
 * What the buttons beside the reason of a service do (#6063), the same on its
 * row and in its Activity (#6028, slice 9).
 */
export function useServiceNextStep(
  model: StepService,
  { edit, listenOn, sshConnectionId, restart }: NextStepTargets
): (step: ServiceNextStep) => void | Promise<void> {
  const run = useServiceStepRunner();
  const { id, kind, name } = model;
  const agentId = model.where.agentId;
  return useCallback(
    (step: ServiceNextStep) =>
      run({ id, kind, name, where: { agentId } }, step, {
        edit,
        listenOn,
        sshConnectionId,
        restart,
      }),
    [run, id, kind, name, agentId, edit, listenOn, sshConnectionId, restart]
  );
}
