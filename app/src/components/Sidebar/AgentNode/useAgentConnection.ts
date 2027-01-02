import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "@/components/ui";
import { useAppStore } from "@/store/appStore";
import { useAgentSetupStatus } from "@/store/agentSetupStatus";
import { frontendLog } from "@/utils/frontendLog";
import { RemoteAgentDefinition } from "@/types/connection";
import { cancelConnectAgent } from "@/services/api";
import { classifyAgentError, ClassifiedAgentError } from "@/utils/classifyAgentError";
import { isAgentNotInstalledError } from "../agentFailureReason";
import { useAgentSetupElapsed } from "@/hooks/useAgentSetupElapsed";
import { connectAgentWithCredentials } from "@/utils/connectAgent";
import { errorMessage } from "@/utils/errorMessage";
import { connectFailureToastId, toastAgentConnectFailure } from "@/hooks/useConnectAgent";
import { agentRowShowing } from "../agentAttention";
import { quoteName } from "@/utils/joinWords";
import type { AgentSetupDialogMode, AgentSetupSource } from "../AgentSetupDialog";
import {
  agentRowPresentation,
  nextAgentRowFailureState,
  type AgentRowFailureState,
} from "./agentRowPresentation";

/**
 * An agent row's connection lifecycle (#5621): connect, abort, disconnect and
 * stop reconnecting, the local failure state the row reads, the setup it may
 * offer and the error dialog's state.
 */
export function useAgentConnection(agent: RemoteAgentDefinition) {
  const connectRemoteAgent = useAppStore((s) => s.connectRemoteAgent);
  const disconnectRemoteAgent = useAppStore((s) => s.disconnectRemoteAgent);
  const requestPassword = useAppStore((s) => s.requestPassword);
  const [connecting, setConnecting] = useState(false);
  const [setupDialogOpen, setSetupDialogOpen] = useState(false);
  // An agent too old to connect opens the same dialog as "Update agent" (#7127);
  // an Unverified one opens it to be replaced, on the verified download (#7880).
  const [setupDialogMode, setSetupDialogMode] = useState<AgentSetupDialogMode>("setup");
  const [setupDialogPreset, setSetupDialogPreset] = useState<AgentSetupSource | undefined>();
  const openSetupDialog = useCallback(
    (mode: AgentSetupDialogMode = "setup", presetSource?: AgentSetupSource) => {
      setSetupDialogMode(mode);
      setSetupDialogPreset(presetSource);
      setSetupDialogOpen(true);
    },
    []
  );
  const [connectionError, setConnectionError] = useState<ClassifiedAgentError | null>(null);
  const [errorDialogOpen, setErrorDialogOpen] = useState(false);
  const isConnected = agent.connectionState === "connected";
  // Never-connected vs failed (#5621): adjust the local failure state while
  // rendering when the connection state changes (React's "adjusting state on a
  // prop change" pattern), so a drop is caught on the render that shows it.
  const [rowFailure, setRowFailure] = useState<AgentRowFailureState>(() => ({
    prev: agent.connectionState,
    failed: false,
    userEnded: false,
    notInstalled: false,
  }));
  if (rowFailure.prev !== agent.connectionState) {
    setRowFailure(nextAgentRowFailureState(rowFailure, agent.connectionState));
  }
  // A connect the user canceled ends in a rejected attempt, not a failure.
  const connectCanceledRef = useRef(false);
  const markUserEnded = useCallback(
    () => setRowFailure((s) => ({ ...s, userEnded: true, failed: false })),
    []
  );
  // A disconnect request that failed leaves the agent up: forget the intent so
  // a later real drop is not mistaken for it.
  const clearUserEnded = useCallback(() => setRowFailure((s) => ({ ...s, userEnded: false })), []);
  // A stored "no agent on the host" error keeps the row neutral across a
  // remount, like the local flag does right after the failed connect (#5851).
  const lastErrorNotInstalled = useMemo(
    () => isAgentNotInstalledError(agent.lastError),
    [agent.lastError]
  );
  // A setup running on (or just finished on) this agent's host (#5906).
  const setupPhase = useAgentSetupStatus((s) => s.phases[agent.id]);
  // Why it failed, while the row says "Setup failed" (#9168).
  const setupFailure = useAgentSetupStatus((s) => s.failures[agent.id]);
  const clearSetupPhase = useAgentSetupStatus((s) => s.clear);
  // Once the agent connects, the finished setup has served its purpose: a
  // later drop must read as a failure again. A failed setup is over too (#9168).
  useEffect(() => {
    if (isConnected && setupPhase !== undefined && setupPhase !== "installing") {
      clearSetupPhase(agent.id);
    }
  }, [isConnected, setupPhase, clearSetupPhase, agent.id]);
  // The running setup's clock (#6692): elapsed time beside "Installing…",
  // and a way out once it has gone quiet.
  const setupElapsed = useAgentSetupElapsed(agent.id);
  const rowPresentation = agentRowPresentation(
    agent.connectionState,
    rowFailure.failed || !!agent.lastError,
    rowFailure.notInstalled || lastErrorNotInstalled,
    setupPhase
  );

  // The failure toast's recovery runs the latest connect, not the one that failed.
  const connectRef = useRef<(reenter: boolean) => Promise<void>>(() => Promise.resolve());
  // `reenter`: Sign in again… asks for the password or passphrase even when
  // one is saved (#10131).
  const connect = useCallback(
    async (reenter: boolean) => {
      // Nor while a setup installs it (a double-click): the row says "Installing…" (#5518).
      if (connecting || setupPhase === "installing") return;
      connectCanceledRef.current = false;

      try {
        const connected = await connectAgentWithCredentials(agent, {
          requestPassword,
          connectRemoteAgent,
          ...(reenter ? { reenter } : {}),
          onAttempt: () => {
            // A new attempt decides the row's state from here on, not the setup
            // that preceded it (#5906).
            useAgentSetupStatus.getState().clear(agent.id);
            setConnecting(true);
          },
        });
        if (connected) toast.dismiss(connectFailureToastId(agent.id));
      } catch (err) {
        // Worded by how the agent signs in (#10131).
        const classified = classifyAgentError(err, agent.config);
        setConnectionError(classified);
        // A failed attempt (not one the user canceled) turns the row red (#5621);
        // a host without the agent yet is a next step, not a failure (#5851).
        if (!connectCanceledRef.current) {
          const notInstalled = classified.category === "agent-missing";
          setRowFailure((s) => ({ ...s, failed: !notInstalled, notInstalled }));
          // No dialog opens by itself (#6184): the row says why with the next
          // steps and Show error (#6526). The user started it from the row, so
          // a toast speaks only when the row is off screen by now (#10133, the
          // rule of #9169), as the palette's connect toasts. A host without the
          // agent is no failure: its row offers Set up agent.
          if (notInstalled || agentRowShowing(agent.id)) {
            toast.dismiss(connectFailureToastId(agent.id));
          } else {
            toastAgentConnectFailure(agent, classified, {
              retry: () => void connectRef.current(false),
              signInAgain: () => void connectRef.current(true),
            });
          }
        }
      } finally {
        setConnecting(false);
      }
    },
    [agent, connectRemoteAgent, requestPassword, connecting, setupPhase]
  );
  useEffect(() => {
    connectRef.current = connect;
  }, [connect]);
  const handleConnect = useCallback(() => connect(false), [connect]);
  const handleSignInAgain = useCallback(() => connect(true), [connect]);

  const handleSetupFromError = useCallback(() => {
    setErrorDialogOpen(false);
    openSetupDialog(connectionError?.category === "agent-outdated" ? "update" : "setup");
  }, [connectionError, openSetupDialog]);

  const handleForceReconnect = useCallback(async () => {
    // A reconnect follows at once, so the hosted tabs wait to resume their
    // sessions instead of ending (#4309).
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id, { endHostedSessions: false });
    } catch (err) {
      // The store action rejects and leaves the feedback to us (#5278). The
      // reconnect still runs: it is what the user asked for, and it reports its
      // own outcome. The store action has already logged the failure.
      toast.failure({ title: `Couldn't disconnect agent`, reason: err });
    }
    void handleConnect();
  }, [agent.id, disconnectRemoteAgent, handleConnect, markUserEnded]);

  // Disconnect — drop the transport but leave persistent daemon-backed
  // remote sessions running so they re-list on the next connect (#1237).
  // The store action rejects on failure without toasting (#5278): report it
  // once here and re-throw, so the header Button (`errorToast={false}`) lands
  // in its error state.
  const handleDisconnect = useCallback(async () => {
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id);
    } catch (err) {
      clearUserEnded();
      // The store action has already logged the failure.
      toast.failure({ title: `Couldn't disconnect agent`, reason: err });
      throw err;
    }
  }, [agent.id, disconnectRemoteAgent, markUserEnded, clearUserEnded]);

  // The context menu has no error state, so the re-throw (already toasted) ends here.
  const handleDisconnectFromMenu = useCallback(() => {
    handleDisconnect().catch((err: unknown) => {
      frontendLog("agent_node", `Disconnect from the menu failed: ${errorMessage(err)}`);
    });
  }, [handleDisconnect]);

  // Cancel an in-flight connect (#1235). Fires cancel_connect_agent, which
  // aborts the blocking SSH + initialize handshake; the backend then emits
  // `disconnected` (single writer), so the state dot returns on its own — no
  // optimistic write here. The prompt-driven `connecting` local state (set by
  // handleConnect) also clears when connectRemoteAgent's promise rejects.
  const handleCancelConnect = useCallback(async () => {
    connectCanceledRef.current = true;
    markUserEnded();
    try {
      await cancelConnectAgent(agent.id);
    } catch (err) {
      frontendLog("agent_node", `Failed to abort agent connect: ${errorMessage(err)}`);
      toast.failure({
        title: `Couldn't abort the connect to ${quoteName(agent.name)}`,
        reason: err,
      });
    }
  }, [agent.id, agent.name, markUserEnded]);

  // Stop a running reconnect (#7125): a Disconnect, which the backend lets
  // supersede the reconnect loop. The row then reads Not connected, as after
  // any Disconnect, and the agent's open tabs end.
  const handleStopReconnecting = useCallback(async () => {
    markUserEnded();
    try {
      await disconnectRemoteAgent(agent.id);
    } catch (err) {
      clearUserEnded();
      toast.failure({
        title: `Couldn't stop reconnecting to ${quoteName(agent.name)}`,
        reason: err,
      });
    }
  }, [agent.id, agent.name, disconnectRemoteAgent, markUserEnded, clearUserEnded]);

  return {
    setupDialogOpen,
    setSetupDialogOpen,
    setupDialogMode,
    setupDialogPreset,
    openSetupDialog,
    connectionError,
    setConnectionError,
    errorDialogOpen,
    setErrorDialogOpen,
    setupPhase,
    setupFailure,
    setupElapsed,
    rowPresentation,
    markUserEnded,
    clearUserEnded,
    handleConnect,
    handleSignInAgain,
    handleSetupFromError,
    handleForceReconnect,
    handleDisconnectFromMenu,
    handleCancelConnect,
    handleStopReconnecting,
  };
}

/** What {@link useAgentConnection} returns. */
export type AgentConnection = ReturnType<typeof useAgentConnection>;
