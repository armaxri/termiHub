/**
 * Dialog for setting up a remote agent on a host.
 *
 * Opens in a "detecting" phase: immediately connects via SSH and detects the
 * remote architecture. Once detected, the form leads in plain words, says the
 * detected system as one fact line and offers where the agent comes from
 * (GitHub download by default, a local file as fallback). The build and the
 * install path sit behind a folded Details, which opens by itself when they
 * matter (#9936). In update mode the dialog opens with the versions instead,
 * as the Update agent confirm does, and the source sits in Details too (#9962).
 */

import { useState, useCallback, useEffect, useId, useRef } from "react";
import { flushSync } from "react-dom";
import { Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { open } from "@/services/nativeDialog";
import { RemoteAgentDefinition } from "@/types/connection";
import { RemoteAgentConfig } from "@/types/terminal";
import {
  detectAgentArch,
  setupRemoteAgent,
  cancelAgentSetup,
  RemoteArchInfo,
} from "@/services/api";
import { onAgentSetupProgress } from "@/services/events";
import { isSetupOutcome, useAgentSetupStatus } from "@/store/agentSetupStatus";
import { useAgentSetupElapsed } from "@/hooks/useAgentSetupElapsed";
import { useListenerGroup } from "@/hooks/useTauriListener";
import { useAppStore } from "@/store/appStore";
import { AgentVersionChange } from "@/components/AgentVersionChange/AgentVersionChange";
import {
  Modal,
  Button,
  Input,
  Spinner,
  RadioGroup,
  RadioGroupItem,
  Select,
  type SelectOption,
  Progress,
  Disclosure,
  toast,
} from "@/components/ui";
import {
  agentBinarySourceSummary,
  agentBinarySourceTrust,
  choiceHelp,
  type ChoiceValue,
} from "@/utils/choiceHelp";
import { AgentSetupArchNotice } from "./AgentSetupArchNotice";
import { AgentSetupFailure } from "./AgentSetupFailure";
import { agentSetupSubmitBlocker } from "./agentSetupSubmitBlocker";
import { editConnectionForFailure } from "@/utils/connectFailureActions";
import { MEANING_ICONS } from "@/utils/meaningIcons";
import { AgentSetupLocalFileNotice } from "./AgentSetupLocalFileNotice";
import { useLocalAgentBinaryCheck } from "./useLocalAgentBinaryCheck";
import { AgentSetupPath } from "./AgentSetupPath";
import { AgentSetupUrl } from "./AgentSetupUrl";
import {
  agentSetupToastId,
  settleBackgroundSetupToast,
  showBackgroundSetupToast,
} from "./agentSetupToast";
import { useToastAfterClose } from "@/hooks/useToastAfterClose";
import "./AgentSetupDialog.css";
import { errorMessage } from "@/utils/errorMessage";
import {
  isDownloadFailure,
  setupFailureKindOfError,
  setupFailureView,
  setupStepView,
  type SetupFailureView,
  type SetupStepView,
} from "./agentSetupProgress";

import { previousAgentSetupChoices, rememberAgentSetupChoices } from "./agentSetupChoices";
import { agentSystemLine, hostSystem } from "./agentSetupSystem";
import { ICON_SIZE } from "@/components/ui/iconSize";
import { t } from "@/i18n/catalog";

interface AgentSetupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: RemoteAgentDefinition;
  /**
   * `update`: opened for an agent too old to connect (#7127). The same install
   * runs, but the dialog says "Update agent on …" with an Update button and
   * opens with the Installed → Available block the Update agent confirm shows,
   * the setup fields folded under Details (#9962). `replace`: opened to
   * replace an Unverified agent with a verified one (#7880), again the same
   * install, said as a replacement. Default `setup`.
   */
  mode?: AgentSetupDialogMode;
  /** The installed agent's version, when known (update mode). */
  installedVersion?: string | null;
  /** The version the update installs: this termiHub's (update mode). */
  availableVersion?: string | null;
  /**
   * The binary source the dialog opens on, over the remembered and defaulted
   * one (#7880): `github`, the verified download, to replace an Unverified
   * agent. A host no agent is built for still opens on the local file.
   */
  presetSource?: AgentSetupSource;
}

/** What the setup dialog is opened for: see {@link AgentSetupDialogProps.mode}. */
export type AgentSetupDialogMode = "setup" | "update" | "replace";

/** Where the setup dialog takes the agent binary from. */
export type AgentSetupSource = "github" | "branch" | "local";

type DialogPhase =
  | { kind: "detecting" }
  | { kind: "error"; failure: SetupFailureView }
  | { kind: "ready"; archInfo: RemoteArchInfo }
  | { kind: "running"; view: SetupStepView; message: string };

/**
 * Supported target architectures for GitHub downloads. `system` is the build
 * said in plain words, for the dialog's fact line (#9936).
 */
const ARCH_OPTIONS = [
  {
    suffix: "linux-x64",
    uname: "x86_64",
    os: "Linux",
    label: "linux-x64 (x86_64)",
    system: "Linux on Intel or AMD (x86_64)",
  },
  {
    suffix: "linux-arm64",
    uname: "aarch64",
    os: "Linux",
    label: "linux-arm64 (aarch64)",
    system: "Linux on ARM (aarch64)",
  },
  {
    suffix: "linux-armv7",
    uname: "armv7l",
    os: "Linux",
    label: "linux-armv7 (armv7l)",
    system: "Linux on 32-bit ARM (armv7l)",
  },
  {
    suffix: "macos-x64",
    uname: "x86_64",
    os: "Darwin",
    label: "macos-x64 (x86_64)",
    system: "macOS on Intel (x86_64)",
  },
  {
    suffix: "macos-arm64",
    uname: "arm64",
    os: "Darwin",
    label: "macos-arm64 (arm64)",
    system: "macOS on Apple silicon (arm64)",
  },
  {
    suffix: "windows-x64",
    uname: "x86_64",
    os: "Windows_NT",
    label: "windows-x64 (x86_64)",
    system: "Windows on Intel or AMD (x86_64)",
  },
  {
    suffix: "windows-arm64",
    uname: "arm64",
    os: "Windows_NT",
    label: "windows-arm64 (aarch64)",
    system: "Windows on ARM (aarch64)",
  },
] as const;

type ArchSuffix = (typeof ARCH_OPTIONS)[number]["suffix"];

/** {@link ARCH_OPTIONS} projected onto the shared `ui/Select` option shape. */
const ARCH_SELECT_OPTIONS: SelectOption[] = ARCH_OPTIONS.map((o) => ({
  value: o.suffix,
  label: o.label,
}));

/** The remote install path field's id (its label, and the no-write-access fix). */
const REMOTE_PATH_ID = "agent-setup-remote-path";

/** The id of the footer line that says why the primary button is off (#8519). */
const SUBMIT_REASON_ID = "agent-setup-submit-reason";

/** Default POSIX install path. */
const POSIX_INSTALL_PATH = "~/.local/bin/termihub-agent";

/**
 * Fixed Windows install location. The backend always installs the agent under
 * `%LOCALAPPDATA%\termiHub\agent\` on Windows, so this path is informational
 * (the backend ignores a custom path on Windows for Phase 1).
 */
const WINDOWS_INSTALL_PATH = "%LOCALAPPDATA%\\termiHub\\agent\\termihub-agent.exe";

/**
 * The POSIX install path the wizard starts with: the agent's saved custom
 * `agentPath` when it has one, so an untouched field installs where the next
 * connect runs the agent (#5532); otherwise the default. A saved Windows path
 * (drive letter, backslash, `%VAR%`, `$env:`) does not apply to a POSIX host.
 */
function initialPosixInstallPath(agentPath: string | undefined): string {
  const path = agentPath?.trim() ?? "";
  const isWindowsPath =
    /^[A-Za-z]:([\\/]|$)/.test(path) ||
    path.includes("\\") ||
    path.includes("%") ||
    path.startsWith("$env:");
  return path === "" || isWindowsPath ? POSIX_INSTALL_PATH : path;
}

function isKnownSuffix(s: string | null): s is ArchSuffix {
  return ARCH_OPTIONS.some((o) => o.suffix === s);
}

/** Returns true if a detected `uname -s` / `%OS%` names a Windows host. */
function isWindowsOsName(os: string): boolean {
  return /^(mingw|msys|cygwin|windows)/i.test(os);
}

/** Returns true if the given arch suffix targets a Windows host. */
function isWindowsSuffix(s: ArchSuffix): boolean {
  return ARCH_OPTIONS.find((o) => o.suffix === s)?.os === "Windows_NT";
}

/**
 * The release-asset file-name tail for an arch suffix: Windows agents are
 * published as `termihub-agent-windows-<arch>.exe` (the shared scheme in
 * `crates/core/src/agent_release_asset.rs`, #4302).
 */
function assetFileTail(s: ArchSuffix): string {
  return isWindowsSuffix(s) ? `${s}.exe` : s;
}

export function AgentSetupDialog({
  open: isOpen,
  onOpenChange,
  agent,
  mode = "setup",
  installedVersion,
  availableVersion,
  presetSource,
}: AgentSetupDialogProps) {
  const updating = mode === "update";
  const replacing = mode === "replace";
  const [loading, setLoading] = useState(false);
  const busyLabel = updating ? "Updating…" : replacing ? "Replacing…" : "Setting up…";
  const [phase, setPhase] = useState<DialogPhase>({ kind: "detecting" });
  // `null` until a build is chosen: a host no agent is built for gets no
  // guessed preselection (#6659).
  const [selectedArch, setSelectedArch] = useState<ArchSuffix | null>(null);
  const [allowMismatch, setAllowMismatch] = useState(false);
  // The folded Details with the build and the install path (#9936): closed on
  // a detected, supported host, opened by itself when they matter.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const posixInstallPath = initialPosixInstallPath(agent.config.agentPath);
  const [remotePath, setRemotePath] = useState(posixInstallPath);
  const [binarySource, setBinarySource] = useState<AgentSetupSource>("github");
  const [branchName, setBranchName] = useState("");
  const [localBinaryPath, setLocalBinaryPath] = useState("");
  // A local file is not verified by termiHub: it needs an explicit confirmation
  // (#7672), asked afresh each time the source is picked.
  const [allowUnverified, setAllowUnverified] = useState(false);
  // A local file with a valid `.sig` sidecar is verified and needs no
  // confirmation; one whose signature fails is refused (#7776).
  const localCheck = useLocalAgentBinaryCheck(binarySource === "local" ? localBinaryPath : "");
  const localFileReady =
    localCheck?.status !== "rejected" && (localCheck?.status === "verified" || allowUnverified);
  const [submitError, setSubmitError] = useState<SetupFailureView | null>(null);
  // After a failure the primary button tries again: it says Retry, with the
  // retry glyph, instead of "Start setup" (#8519).
  const retrying = submitError !== null && !loading;
  const submitLabel = loading
    ? busyLabel
    : retrying
      ? t("connection.verb.retry")
      : updating
        ? "Update"
        : replacing
          ? "Replace"
          : "Start setup";
  // The failure below the form is scrolled into view when it appears (#8519).
  const submitErrorRef = useRef<HTMLDivElement>(null);

  const configRef = useRef<RemoteAgentConfig | null>(null);
  // The local-file path field, focused when an unsupported host opens the
  // dialog on that source (#6793).
  const localPathRef = useRef<HTMLInputElement>(null);
  const [focusLocalPath, setFocusLocalPath] = useState(false);
  // The last setup of this agent failed to get the binary: the dialog leads
  // with the local file instead of the source that just failed (#7881).
  const [lastDownloadFailed, setLastDownloadFailed] = useState(false);
  // The progress listener is registered from the Start Setup click; the group
  // unlistens it on unmount, including one still registering (#4576).
  const progressListener = useListenerGroup();
  // A setup is running from this dialog: closing it mid-run hands the report
  // to one toast (#6721). While it is open, its progress block is the only one.
  const runningRef = useRef(false);
  // The step the running setup is on, which the toast says once it took over (#9497).
  const runningStepRef = useRef<string | undefined>(undefined);
  runningStepRef.current = phase.kind === "running" ? phase.view.heading : undefined;
  // A result raised while the dialog is open lands in its status line and
  // vanishes with it (#5830), so results are raised once it closed (#6718).
  const afterClose = useToastAfterClose(isOpen);
  const addTab = useAppStore((s) => s.addTab);
  const requestPassword = useAppStore((s) => s.requestPassword);

  const detectedInfo = phase.kind === "ready" ? phase.archInfo : null;
  const hostSuffix =
    detectedInfo && isKnownSuffix(detectedInfo.archSuffix) ? detectedInfo.archSuffix : null;
  const hostUnsupported = detectedInfo !== null && hostSuffix === null;
  // Only a dev build offers (unsigned) branch builds; the backend refuses them
  // in a release build too (#7672).
  const branchBuildsAllowed = detectedInfo?.branchBuildsAllowed ?? false;
  // A dev build downloads its dev channel's agent, not the released one (#7879).
  const devChannel = detectedInfo?.devChannel ?? null;
  // No build is released for an unsupported host: the network sources have
  // nothing to fetch until the user picks a build for another processor by
  // hand (#6793). Why, said in place on each.
  const networkSourcesReason =
    hostUnsupported && selectedArch === null && detectedInfo
      ? `No ${detectedInfo.arch} build is released.`
      : null;
  // A download of a build that is not the host's own needs the user's
  // explicit confirmation; the backend refuses it otherwise (#6659).
  const mismatchedBuild =
    detectedInfo !== null &&
    binarySource !== "local" &&
    selectedArch !== null &&
    selectedArch !== hostSuffix
      ? selectedArch
      : null;
  const isWindows =
    selectedArch !== null
      ? isWindowsSuffix(selectedArch)
      : detectedInfo !== null && isWindowsOsName(detectedInfo.os);
  // The build and the install path matter here: no agent is built for the
  // host, a build for another processor is picked, or a local file is used
  // (#9936). Details opens by itself then; the user can still fold it.
  const detailsMatter = hostUnsupported || mismatchedBuild !== null || binarySource === "local";
  useEffect(() => {
    if (detailsMatter) setDetailsOpen(true);
  }, [detailsMatter]);
  // The running setup's clock: elapsed time, and a stall note once it is quiet.
  const setupElapsed = useAgentSetupElapsed(agent.id);

  /** Tear down the progress subscription (idempotent). */
  const stopProgressListener = useCallback(() => {
    progressListener.release();
  }, [progressListener]);

  const runDetection = useCallback(async () => {
    setPhase({ kind: "detecting" });
    setSubmitError(null);

    try {
      const config: RemoteAgentConfig = { ...agent.config };

      if (config.authMethod === "password" && !config.password) {
        // The agent's name titles the prompt, so a queued prompt says which
        // agent it is for (#4475).
        const answer = await requestPassword(config.host, config.username, "", "password", {
          label: agent.name,
        });
        if (!answer) {
          onOpenChange(false);
          return;
        }
        config.password = answer.password;
      }

      configRef.current = config;
      const archInfo = await detectAgentArch(config);
      setPhase({ kind: "ready", archInfo });
      setSelectedArch(isKnownSuffix(archInfo.archSuffix) ? archInfo.archSuffix : null);
      setAllowMismatch(false);
      if (archInfo.buildBranch) setBranchName(archInfo.buildBranch);
      if (!isKnownSuffix(archInfo.archSuffix)) {
        // No agent is built for this processor: a local file is the one
        // source that can work, so the dialog opens on it (#6793).
        setBinarySource("local");
        setFocusLocalPath(true);
      } else if (archInfo.buildBranch && archInfo.branchBuildsAllowed) {
        setBinarySource("branch");
      }
      // A setup started before in this session: open on what it was started
      // with (#7326), so "Set up again" is not a form to fill in again.
      const previous = previousAgentSetupChoices(agent.id);
      if (previous) {
        const sourceOffered = previous.binarySource !== "branch" || archInfo.branchBuildsAllowed;
        if (
          sourceOffered &&
          (previous.binarySource === "local" || isKnownSuffix(archInfo.archSuffix))
        ) {
          setBinarySource(previous.binarySource);
        }
        if (previous.branchName) setBranchName(previous.branchName);
        setLocalBinaryPath(previous.localBinaryPath);
      }
      // A download that failed (not published, or not reachable) fails the
      // same way again: lead with the local file instead (#7881).
      const lastFailure = useAgentSetupStatus.getState().lastFailureKind[agent.id];
      const downloadFailed =
        (previous?.binarySource ?? "github") !== "local" && isDownloadFailure(lastFailure);
      setLastDownloadFailed(downloadFailed);
      if (downloadFailed) {
        setBinarySource("local");
        setFocusLocalPath(true);
      }
      // Opened for a source (#7880): it wins over the remembered and the
      // defaulted one, unless the host has no agent build to download.
      if (presetSource && (presetSource === "local" || isKnownSuffix(archInfo.archSuffix))) {
        const presetOffered = presetSource !== "branch" || archInfo.branchBuildsAllowed;
        if (presetOffered) {
          setBinarySource(presetSource);
          setLastDownloadFailed(false);
          setFocusLocalPath(presetSource === "local");
        }
      }
    } catch (err) {
      setPhase({
        kind: "error",
        failure: setupFailureView(setupFailureKindOfError(err), errorMessage(err)),
      });
    }
  }, [agent, requestPassword, onOpenChange, presetSource]);

  // Keep the install-path field in sync with the selected target OS: Windows
  // installs to a fixed `%LOCALAPPDATA%` location, POSIX to `~/.local/bin`.
  useEffect(() => {
    setRemotePath(isWindows ? WINDOWS_INSTALL_PATH : posixInstallPath);
  }, [isWindows, posixInstallPath]);

  // Put the cursor in the local path once the form shows it (#6793).
  useEffect(() => {
    if (!focusLocalPath || phase.kind !== "ready" || binarySource !== "local") return;
    localPathRef.current?.focus();
    setFocusLocalPath(false);
  }, [focusLocalPath, phase.kind, binarySource]);

  // Picking another source drops the local file's confirmation (#7672).
  useEffect(() => {
    setAllowUnverified(false);
  }, [binarySource]);

  useEffect(() => {
    if (!isOpen) {
      // Leaving the dialog: drop any live progress subscription. A setup still
      // running is reported by a toast from now on (#6721).
      stopProgressListener();
      if (runningRef.current) {
        showBackgroundSetupToast(agent.id, agent.name, runningStepRef.current);
      }
      runningRef.current = false;
      return;
    }
    setRemotePath(posixInstallPath);
    setDetailsOpen(false);
    setBinarySource("github");
    setBranchName("");
    setLocalBinaryPath("");
    setLastDownloadFailed(false);
    setLoading(false);
    setSubmitError(null);
    configRef.current = null;
    runDetection();
    // Keyed on the open/close transition only: the state setters are stable and
    // `runDetection` is intentionally omitted so a change to its inputs (agent /
    // requestPassword / onOpenChange) cannot restart the reset + detection while
    // the dialog is already open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleBrowse = useCallback(async () => {
    const selected = await open({
      multiple: false,
      title: "Select the agent file",
    });
    if (selected) {
      setLocalBinaryPath(selected as string);
    }
  }, []);

  /** A rejected sign-in's fix (#8519): the agent's editor, on its sign-in fields. */
  const handleEditAgent = useCallback(() => {
    onOpenChange(false);
    editConnectionForFailure(agent.id, "auth", "ssh");
  }, [agent.id, onOpenChange]);

  /** A host that refused the write (#8519): the cursor in the install path. */
  const handleChangeInstallPath = useCallback(() => {
    // The path sits in Details: open it first, or the field cannot take focus.
    flushSync(() => setDetailsOpen(true));
    document.getElementById(REMOTE_PATH_ID)?.focus();
  }, []);

  useEffect(() => {
    if (submitError) submitErrorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [submitError]);

  const handleSetup = useCallback(async () => {
    if (!configRef.current || phase.kind !== "ready") return;
    if (binarySource === "local" && !localBinaryPath) return;
    if (binarySource === "branch" && (!branchBuildsAllowed || !branchName.trim())) return;
    if (binarySource === "local" && !localFileReady) return;
    if (binarySource !== "local" && selectedArch === null) return;
    if (mismatchedBuild !== null && !allowMismatch) return;

    setLoading(true);
    setSubmitError(null);
    rememberAgentSetupChoices(agent.id, {
      binarySource,
      branchName: branchName.trim(),
      localBinaryPath,
    });

    const archOption =
      selectedArch === null ? undefined : ARCH_OPTIONS.find((o) => o.suffix === selectedArch);
    const remoteOs = archOption?.os ?? phase.archInfo.os;
    const remoteArch = archOption?.uname ?? phase.archInfo.arch;

    // While the dialog is open, its progress block reports the setup; a toast
    // takes over only once it closes (#6721).
    try {
      const binarySourcePayload =
        binarySource === "github"
          ? ({ type: "githubDownload" } as const)
          : binarySource === "branch"
            ? ({ type: "branchBuild", branch: branchName.trim() } as const)
            : ({ type: "localFile", path: localBinaryPath } as const);

      // Subscribe before initiating so no early progress event is missed. The
      // upload + script injection run in the background and stream steps here.
      stopProgressListener();
      const held = await progressListener.attach(() =>
        onAgentSetupProgress((agentId, step, message, sessionId, detail) => {
          if (agentId !== agent.id) return;
          // The agent row follows the setup (#5906); the app-wide listener
          // does the same once this dialog is closed.
          useAgentSetupStatus
            .getState()
            .applyProgress(agentId, step, message, sessionId, detail?.failureKind);

          if (step === "sent") {
            // The commands run in the setup tab, and the app-wide listener
            // reports the outcome: a checked Windows setup's (#5992), a POSIX
            // setup's once its shell ended (#5518). Nothing is installed yet.
            runningRef.current = false;
            stopProgressListener();
            onOpenChange(false);
            return;
          }

          if (step === "done") {
            runningRef.current = false;
            // toast-policy: background — the deploy runs on after its dialog closed
            afterClose(() =>
              toast.success(
                updating
                  ? `Updated the agent on ${agent.name}`
                  : replacing
                    ? `Replaced the agent on ${agent.name}`
                    : `Agent installed on ${agent.name}`,
                { id: agentSetupToastId(agent.id) }
              )
            );
            stopProgressListener();
            onOpenChange(false);
            return;
          }

          if (step === "error" || step === "cancelled") {
            // The open dialog says it in place: no toast beside it (#6721).
            const failure = setupFailureView(detail?.failureKind, message);
            runningRef.current = false;
            stopProgressListener();
            setSubmitError(step === "cancelled" ? null : failure);
            setPhase({ kind: "ready", archInfo: phase.archInfo });
            setLoading(false);
            return;
          }

          if (isSetupOutcome(step)) {
            // Any other outcome (installed, failed, unknown, ended) ends the
            // run too (#8520): its setup tab and the app-wide listener say it
            // once, so the dialog steps aside and leaves no loading toast.
            runningRef.current = false;
            stopProgressListener();
            onOpenChange(false);
            return;
          }

          // In-flight step: reflect the live status in the running row.
          setPhase({ kind: "running", view: setupStepView({ ...detail, step }), message });
        })
      );
      if (!held) {
        // The dialog closed or unmounted while subscribing: the late listener is
        // already unlistened, so abandon the deploy instead of starting it blind.
        setLoading(false);
        return;
      }

      // The agent row reads "Installing…" from here on (#5906).
      useAgentSetupStatus.getState().markInstalling(agent.id);
      runningRef.current = true;
      const result = await setupRemoteAgent(agent.id, configRef.current, {
        binarySource: binarySourcePayload,
        remoteOs,
        remoteArch,
        remotePath,
        detectedOs: phase.archInfo.os,
        detectedArch: phase.archInfo.arch,
        allowArchMismatch: mismatchedBuild !== null && allowMismatch,
      });

      // The SSH terminal session now exists — surface it immediately so the user
      // watches the setup, then enter the running phase to track background steps.
      const cfg = configRef.current;
      const setupTabId = addTab(
        `Setup: ${agent.name}`,
        "ssh",
        {
          type: "ssh",
          config: {
            host: cfg.host,
            port: cfg.port,
            username: cfg.username,
            authMethod: cfg.authMethod,
            password: cfg.password,
            keyPath: cfg.keyPath,
            enableX11Forwarding: false,
          },
        },
        { contentType: "terminal", sessionId: result.sessionId }
      );
      // The tab says when the setup is over (#5865): on POSIX through the exit
      // code of the shell its script replaced, on Windows (whose exit code says
      // nothing) through the backend's check of the host (#5992).
      if (setupTabId) {
        useAgentSetupStatus.getState().registerSetupTab(setupTabId, {
          agentId: agent.id,
          agentName: agent.name,
          sessionId: result.sessionId,
          reportsExit: !isWindows,
        });
      }

      setPhase({
        kind: "running",
        view: setupStepView({ step: "connect" }),
        message: "Setup started…",
      });
    } catch (err) {
      const message = errorMessage(err);
      runningRef.current = false;
      stopProgressListener();
      useAgentSetupStatus.getState().clear(agent.id);
      setSubmitError(setupFailureView(setupFailureKindOfError(err), message));
      setLoading(false);
      // The open dialog shows the failure; one closed meanwhile handed the
      // report to its toast, which settles here (#6721).
      settleBackgroundSetupToast(agent.id, "error", message, setupFailureKindOfError(err));
    }
  }, [
    phase,
    selectedArch,
    mismatchedBuild,
    allowMismatch,
    isWindows,
    binarySource,
    branchBuildsAllowed,
    localFileReady,
    branchName,
    localBinaryPath,
    remotePath,
    agent,
    addTab,
    updating,
    replacing,
    onOpenChange,
    stopProgressListener,
    progressListener,
    afterClose,
  ]);

  /**
   * Cancel an in-flight setup: fire the backend cancellation token (which aborts
   * the background upload/injection and rolls back the partial upload), then
   * close the dialog. The rollback continues on the backend and surfaces via the
   * SSH terminal + a progress toast.
   */
  const handleCancelRunning = useCallback(async () => {
    try {
      await cancelAgentSetup(agent.id);
      // The cancel reports through its own toast; no second one on close.
      runningRef.current = false;
      // toast-policy: background — resolves the background deploy's progress toast
      afterClose(() =>
        toast.success(`Canceling the agent setup on ${agent.name}…`, {
          id: agentSetupToastId(agent.id),
        })
      );
    } catch (err) {
      toast.failure({ title: "Couldn't cancel the agent setup", reason: err });
      throw err;
    } finally {
      stopProgressListener();
    }
    onOpenChange(false);
  }, [agent.id, agent.name, onOpenChange, stopProgressListener, afterClose]);

  const effectiveDownloadUrl =
    phase.kind === "ready" && selectedArch !== null
      ? `${phase.archInfo.downloadBaseUrl}${assetFileTail(selectedArch)}`
      : null;

  const sanitizeBranch = (b: string) =>
    b
      .replace(/[^a-zA-Z0-9-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "");

  const branchBuildUrl =
    branchName.trim() && selectedArch !== null
      ? `https://github.com/armaxri/termiHub/releases/download/agent-branch-${sanitizeBranch(branchName.trim())}/termihub-agent-${assetFileTail(selectedArch)}`
      : null;

  // The local file is the one source that can work on an unsupported host:
  // it leads the list there, so it sits right under the warning (#6793). It
  // leads too after a download failed (#7881).
  const localFirst = hostUnsupported || lastDownloadFailed;
  const localOption = (
    <SourceOption
      value="local"
      selected={binarySource === "local"}
      label="Use local file"
      devChannel={devChannel}
    >
      {binarySource === "local" && (
        <div className="agent-setup-dialog__file-row">
          <Input
            ref={localPathRef}
            value={localBinaryPath}
            onChange={(e) => setLocalBinaryPath(e.target.value)}
            placeholder="Path to the agent file"
            data-testid="agent-setup-binary-path"
          />
          <Button variant="secondary" onClick={handleBrowse} data-testid="agent-setup-browse">
            Browse
          </Button>
        </div>
      )}
      {binarySource === "local" && localBinaryPath && (
        <AgentSetupLocalFileNotice
          check={localCheck}
          allowUnverified={allowUnverified}
          onAllowUnverifiedChange={setAllowUnverified}
        />
      )}
    </SourceOption>
  );

  // The detected system and where the agent comes from. A setup leads with
  // them; an update folds them under Details, below the versions (#9962).
  const readyArch = phase.kind === "ready" ? phase : null;
  const systemLine = readyArch && (
    <p className="agent-setup-dialog__system" data-testid="agent-setup-system">
      {agentSystemLine(
        selectedArch !== null
          ? ARCH_OPTIONS.find((o) => o.suffix === selectedArch)!.system
          : hostSystem(readyArch.archInfo.os, readyArch.archInfo.arch)
      )}
    </p>
  );
  const sourceField = (
    <div className="agent-setup-dialog__field">
      <span className="agent-setup-dialog__label" id="agent-setup-binary-source-label">
        Where the agent comes from
      </span>
      {lastDownloadFailed && (
        <span
          className="agent-setup-dialog__arch-hint"
          role="status"
          data-testid="agent-setup-last-download-failed"
        >
          The last download failed. Pick another source, such as a local file.
        </span>
      )}
      <RadioGroup
        className="agent-setup-dialog__source-selector"
        value={binarySource}
        onValueChange={(v) => setBinarySource(v as AgentSetupSource)}
        aria-labelledby="agent-setup-binary-source-label"
      >
        {localFirst && localOption}
        <SourceOption
          value="github"
          selected={binarySource === "github"}
          label="Download from GitHub"
          devChannel={devChannel}
          disabledReason={networkSourcesReason}
        >
          {effectiveDownloadUrl && <AgentSetupUrl url={effectiveDownloadUrl} />}
        </SourceOption>

        {branchBuildsAllowed && (
          <SourceOption
            value="branch"
            selected={binarySource === "branch"}
            label="Branch build"
            devChannel={devChannel}
            disabledReason={networkSourcesReason}
          >
            {binarySource === "branch" && (
              <>
                <Input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="e.g. feature/666-my-branch"
                  data-testid="agent-setup-branch-name"
                />
                {branchBuildUrl && <AgentSetupUrl url={branchBuildUrl} />}
              </>
            )}
          </SourceOption>
        )}

        {!localFirst && localOption}
      </RadioGroup>
    </div>
  );

  // Why Start setup is off, said beside it (#8519); only while the form shows.
  const submitBlocker =
    phase.kind === "ready" && !loading
      ? agentSetupSubmitBlocker({
          binarySource,
          archSelected: selectedArch !== null,
          branchName,
          branchBuildsAllowed,
          localBinaryPath,
          localCheck,
          allowUnverified,
          mismatchedBuild: mismatchedBuild !== null,
          allowMismatch,
        })
      : null;
  const isSubmitDisabled = loading || phase.kind !== "ready" || submitBlocker !== null;

  return (
    <Modal
      open={isOpen}
      onOpenChange={onOpenChange}
      title={
        updating
          ? `Update agent on ${agent.name}`
          : replacing
            ? `Replace agent on ${agent.name}`
            : `Set up agent: ${agent.name}`
      }
      footer={
        phase.kind === "running" ? (
          <Button
            variant="danger"
            onClick={handleCancelRunning}
            pendingLabel="Canceling…"
            data-testid="agent-setup-cancel-running"
          >
            Cancel setup
          </Button>
        ) : (
          <>
            {submitBlocker && (
              <span
                className="ui-modal__foot-note"
                id={SUBMIT_REASON_ID}
                data-testid="agent-setup-submit-reason"
              >
                {submitBlocker}
              </span>
            )}
            <Button
              variant="secondary"
              onClick={() => onOpenChange(false)}
              data-testid="agent-setup-cancel"
            >
              Cancel
            </Button>
            {/* A failed detection offers its own Retry: nothing to start yet. */}
            {phase.kind !== "error" && (
              <Button
                variant="primary"
                icon={
                  retrying ? (
                    <MEANING_ICONS.retry size={ICON_SIZE.sm} />
                  ) : updating ? (
                    // The Update agent confirm's glyph: one update, one look (#9962).
                    <MEANING_ICONS.update size={ICON_SIZE.xs} aria-hidden="true" />
                  ) : undefined
                }
                onClick={handleSetup}
                disabled={isSubmitDisabled}
                aria-describedby={submitBlocker ? SUBMIT_REASON_ID : undefined}
                data-testid="agent-setup-submit"
              >
                {submitLabel}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="agent-setup-dialog__body">
        {updating ? (
          <>
            <AgentVersionChange
              installedVersion={installedVersion}
              availableVersion={availableVersion}
              testId="agent-setup-update-versions"
            />
            <p
              className="agent-setup-dialog__description"
              data-testid="agent-setup-update-description"
            >
              termiHub updates its agent on {agent.config.host} so it works with this termiHub. You
              can watch it in an SSH terminal.
            </p>
          </>
        ) : replacing ? (
          <p
            className="agent-setup-dialog__description"
            data-testid="agent-setup-replace-description"
          >
            termiHub replaces the unverified agent on {agent.config.host} with a verified one. You
            can watch it in an SSH terminal.
          </p>
        ) : (
          <p className="agent-setup-dialog__description" data-testid="agent-setup-description">
            termiHub installs its agent on {agent.config.host}. You can watch it in an SSH terminal.
          </p>
        )}

        {phase.kind === "detecting" && (
          <div className="agent-setup-dialog__detecting">
            <Spinner size={ICON_SIZE.xl} label={null} />
            <span className="agent-setup-dialog__detecting-label">
              Connecting and checking the host's system…
            </span>
          </div>
        )}

        {phase.kind === "running" && (
          <div className="agent-setup-dialog__running" data-testid="agent-setup-progress">
            <Spinner size={ICON_SIZE.xl} label={null} />
            <div className="agent-setup-dialog__running-text">
              <span className="agent-setup-dialog__running-step">{phase.view.heading}</span>
              {phase.view.fraction === null ? (
                <span className="agent-setup-dialog__running-message">{phase.message}</span>
              ) : (
                <>
                  <Progress
                    value={phase.view.fraction * 100}
                    label="Upload progress"
                    className="agent-setup-dialog__upload-bar"
                  />
                  <span
                    className="agent-setup-dialog__running-message"
                    data-testid="agent-setup-upload-bytes"
                  >
                    {phase.view.bytesText}
                  </span>
                </>
              )}
              {setupElapsed && (
                <span
                  className={`agent-setup-dialog__running-elapsed${setupElapsed.stalled ? " agent-setup-dialog__running-elapsed--stalled" : ""}`}
                  role={setupElapsed.stalled ? "status" : undefined}
                  data-testid="agent-setup-elapsed"
                >
                  {setupElapsed.stalled
                    ? `Still working on ${phase.view.label.toLowerCase()}… No progress for ${setupElapsed.quietFor}. Cancel setup stops it.`
                    : `${setupElapsed.elapsed} elapsed`}
                </span>
              )}
            </div>
          </div>
        )}

        {phase.kind === "error" && (
          <AgentSetupFailure
            failure={phase.failure}
            testId="agent-setup-detect-error"
            onRetry={runDetection}
            onEditAgent={handleEditAgent}
          />
        )}

        {phase.kind === "ready" && (
          <>
            {!updating && systemLine}
            <AgentSetupArchNotice
              hostOs={phase.archInfo.os}
              hostArch={phase.archInfo.arch}
              hostUnsupported={hostUnsupported}
              mismatchedBuild={mismatchedBuild}
              allowMismatch={allowMismatch}
              onAllowMismatchChange={setAllowMismatch}
            />
            {!updating && sourceField}

            <Disclosure
              className="agent-setup-dialog__details"
              summary="Details"
              open={detailsOpen}
              onToggle={(e) => setDetailsOpen(e.currentTarget.open)}
              data-testid="agent-setup-details"
              summaryProps={{ "data-testid": "agent-setup-details-summary" }}
            >
              <div className="agent-setup-dialog__details-body">
                {/* An update leads with the versions; how it installs is detail (#9962). */}
                {updating && systemLine}
                {updating && sourceField}
                <div className="agent-setup-dialog__field">
                  <label className="agent-setup-dialog__label" htmlFor="arch-select">
                    Agent build
                  </label>
                  <Select
                    id="arch-select"
                    value={selectedArch ?? ""}
                    onChange={(v) => {
                      if (!isKnownSuffix(v)) return;
                      setSelectedArch(v);
                      // A new choice needs its own confirmation.
                      setAllowMismatch(false);
                    }}
                    options={ARCH_SELECT_OPTIONS}
                    placeholder="Select a build"
                    data-testid="agent-setup-arch-select"
                  />
                  <span className="agent-setup-dialog__arch-hint">
                    Detected: {hostSystem(phase.archInfo.os, phase.archInfo.arch)}
                  </span>
                </div>

                <div className="agent-setup-dialog__field">
                  <label className="agent-setup-dialog__label" htmlFor={REMOTE_PATH_ID}>
                    Install path on the host
                  </label>
                  <AgentSetupPath
                    id={REMOTE_PATH_ID}
                    value={remotePath}
                    onChange={setRemotePath}
                    readOnly={isWindows}
                    data-testid="agent-setup-remote-path"
                  />
                  {isWindows && (
                    <span className="agent-setup-dialog__arch-hint">
                      On Windows the agent is always installed under %LOCALAPPDATA%\termiHub\agent.
                    </span>
                  )}
                </div>
              </div>
            </Disclosure>
          </>
        )}

        {submitError && (
          <AgentSetupFailure
            ref={submitErrorRef}
            failure={submitError}
            testId="agent-setup-error"
            onEditAgent={handleEditAgent}
            onChangeInstallPath={isWindows ? undefined : handleChangeInstallPath}
          />
        )}
      </div>
    </Modal>
  );
}

/** Props for {@link SourceOption}. */
interface SourceOptionProps {
  value: ChoiceValue<"agentBinarySource">;
  label: string;
  selected: boolean;
  /**
   * The dev channel a dev build downloads from (`develop`, `main`), or `null`
   * in a release build: the download names it instead of "released" (#7879).
   */
  devChannel: string | null;
  /**
   * Why this source cannot be used here, said in place of its summary; the
   * option is disabled while set (#6793).
   */
  disabledReason?: string | null;
  /** What only the chosen option shows: the URL, the branch or the file. */
  children?: React.ReactNode;
}

/**
 * One binary source: its radio and name, a line saying what it means
 * (#6036) and one saying how far it is trusted, so the sources can be
 * compared by trust before one is picked (#7879). The chosen one also says
 * how it works and when to pick it, in place under it, so the options stay
 * in view while comparing; the others
 * carry it as their description. The help's lead sentence only restates the
 * summary line, so it is said once (#6721).
 */
function SourceOption({
  value,
  label,
  selected,
  devChannel,
  disabledReason,
  children,
}: SourceOptionProps) {
  const id = useId();
  const help = choiceHelp("agentBinarySource", value)!;
  const more = help.lines.slice(1).join(" ");
  const TrustIcon = value === "github" ? ShieldCheck : value === "branch" ? ShieldAlert : Shield;
  if (disabledReason) {
    // Only the name and why it is off: a source that cannot be picked needs no
    // explanation of how it works, and the one that can stays in view (#6793).
    return (
      <label className="agent-setup-dialog__source-option agent-setup-dialog__source-option--disabled">
        <div className="agent-setup-dialog__source-option-header">
          <RadioGroupItem
            value={value}
            disabled
            aria-label={label}
            aria-describedby={`${id}-reason`}
            data-testid={`agent-setup-source-${value}`}
          />
          <span>{label}</span>
        </div>
        <div
          className="agent-setup-dialog__source-summary"
          id={`${id}-reason`}
          data-testid={`agent-setup-source-${value}-disabled-reason`}
        >
          {disabledReason}
        </div>
      </label>
    );
  }
  return (
    <label
      className={`agent-setup-dialog__source-option${selected ? " agent-setup-dialog__source-option--selected" : ""}`}
    >
      <div className="agent-setup-dialog__source-option-header">
        <RadioGroupItem
          value={value}
          aria-label={label}
          aria-describedby={`${id}-summary ${id}-trust ${id}-lines`}
          data-testid={`agent-setup-source-${value}`}
        />
        <span>{label}</span>
      </div>
      <div
        className="agent-setup-dialog__source-summary"
        id={`${id}-summary`}
        data-testid={`agent-setup-source-${value}-summary`}
      >
        {agentBinarySourceSummary(value, devChannel)}
      </div>
      <div
        className={`agent-setup-dialog__source-summary agent-setup-dialog__source-trust agent-setup-dialog__source-trust--${value}`}
      >
        <TrustIcon
          className="agent-setup-dialog__source-trust-icon"
          size={ICON_SIZE.sm}
          aria-hidden="true"
        />
        <span id={`${id}-trust`} data-testid={`agent-setup-source-${value}-trust`}>
          {agentBinarySourceTrust(value, devChannel)}
        </span>
      </div>
      {selected ? (
        <div
          className="agent-setup-dialog__source-summary agent-setup-dialog__source-help"
          id={`${id}-lines`}
          data-testid={`agent-setup-source-${value}-help`}
        >
          {more}
        </div>
      ) : (
        <span id={`${id}-lines`} hidden>
          {more}
        </span>
      )}
      {children}
    </label>
  );
}
