/**
 * User-facing message catalog.
 *
 * UI copy that is selected by a structured signal (e.g. the connection-failure
 * hints chosen from a backend error kind) is referenced by a stable message id
 * and resolved here, rather than inlined at the render site. Keeping the copy
 * keyed by id is what lets a locale be added by supplying another table, and
 * it keeps the *selection* of a message (by id) independent of its wording.
 *
 * Only English exists today; {@link t} resolves against it. A new locale adds a
 * `Record<MessageId, string>` table — the type forces it to cover every id.
 */

const en = {
  // ── Connection-failure hints (TerminalConnectionOverlay) ────────────────
  // Timeout guidance is per backend and never mentions the remote agent
  // binary: a timeout means the transport never connected (#2088).
  "connection.hint.timeout.ssh":
    "The connection timed out before the SSH session was established. Check that the host is reachable, the address and port are correct, and that no firewall is blocking the connection.",
  "connection.hint.timeout.telnet":
    "The connection timed out. Check that the host is reachable, the address and port are correct, and that no firewall is blocking the connection.",
  "connection.hint.timeout.serial":
    "The serial port did not respond in time. Check that the device is connected and that the baud rate matches the device.",
  // A container connect names the runtime it uses (#8754).
  "connection.hint.timeout.docker":
    "The connection timed out. Check that Docker is running and that the container is reachable.",
  "connection.hint.timeout.podman":
    "The connection timed out. Check that Podman is running and that the container is reachable.",
  "connection.hint.timeout.dockerOrPodman":
    "The connection timed out. Check that Docker or Podman is running and that the container is reachable.",
  "connection.hint.timeout.local":
    "Starting the local shell timed out. Check that the configured shell exists and is executable.",
  // WSL has no shell setting; a first distribution start is slow (#8754).
  "connection.hint.timeout.wsl":
    "The distribution did not start in time. A first start can take a minute, so select “{action}”. To see why it stalls, run:",
  // A remote desktop that never finished: it hung while connecting (address,
  // port, firewall) or while signing in (the server's security settings, #6481).
  "connection.hint.timeout.rdp":
    "Check that the host and port are correct and reachable. If it stops while signing in, check the server's Network Level Authentication (NLA) and security layer settings.",
  "connection.hint.timeout.vnc":
    "Check that the host and port are correct and reachable, and that the VNC server is running.",
  "connection.hint.timeout.unknown":
    "The connection timed out. Check that the host is reachable, the address and port are correct, and that no firewall is blocking the connection.",
  // A rejected sign-in names only what that protocol signs in with (#6481,
  // #6485): SSH may use a key, Telnet and FTP never do.
  // A rejected sign-in names itself like every other cause (#8465).
  "connection.heading.auth": "Sign-in rejected",
  "connection.heading.auth.key": "Key not accepted",
  "connection.hint.auth.remote":
    "The server rejected the sign-in. Check the user name, password or key.",
  // A rejected key-auth sign-in names the likely cause (#7075): a new key is
  // not in the server's authorized_keys yet.
  "connection.hint.auth.sshKey":
    "The server did not accept the key. Check that its public key is in the server's ~/.ssh/authorized_keys for this user.",
  // A rejected SSH sign-in names only what its method signs in with (#10095);
  // "connection.hint.auth.remote" stays for an unknown method.
  "connection.hint.auth.sshPassword":
    "The server rejected the sign-in. Check the user name and password.",
  "connection.hint.auth.sshAgent":
    "The server accepted none of the keys in your ssh-agent. Check the user name, and that the key is loaded (ssh-add -l) and listed in the server's ~/.ssh/authorized_keys.",
  "connection.hint.auth.sshKeyboard":
    "The server rejected the sign-in. Check the user name and the answers you gave.",
  // A passphrase that does not unlock the key is told apart from a key the
  // server refused (#8841): only this one is fixed by entering it again.
  "connection.heading.auth.passphrase": "Wrong passphrase",
  "connection.hint.auth.passphrase":
    "The passphrase doesn't unlock the key. Enter the key's passphrase again.",
  "connection.hint.auth.passphraseNamed":
    "The passphrase doesn't unlock the key {key}. Enter the key's passphrase again.",
  // A server that does not accept the sign-in method at all (#8842): no
  // secret can help, so the screen names what it accepts and offers Edit
  // connection instead of asking again.
  "connection.heading.auth.methodPassword": "This server doesn't accept password sign-in",
  "connection.heading.auth.methodKey": "This server doesn't accept key sign-in",
  "connection.heading.auth.method": "This server doesn't accept this sign-in method",
  "connection.hint.auth.methodAccepts":
    "It accepts: {methods}. Change how the connection signs in.",
  "connection.hint.auth.methodNone":
    "Change how the connection signs in, or ask the server's administrator which methods it allows.",
  "auth.method.publickey": "public key",
  "auth.method.password": "password",
  "auth.method.keyboardInteractive": "keyboard-interactive / one-time code",
  "auth.method.hostbased": "host-based",
  "auth.method.gssapi": "Kerberos (GSSAPI)",
  "connection.hint.auth.telnet":
    "The server rejected the sign-in. Check the user name and password.",
  "connection.hint.auth.ftp": "The server rejected the sign-in. Check the user name and password.",
  // Remote desktops sign in with a password, never a key (#6481).
  "connection.hint.auth.rdp":
    "The server rejected the sign-in. Check the user name, domain and password.",
  "connection.hint.auth.vnc":
    "The server rejected the sign-in. Check the password, and the user name if the server asks for one.",
  "connection.hint.agentAuth.title": "SSH agent not ready",
  "connection.hint.agentAuth.ssh":
    "Open the connection editor and use the “Set up SSH agent” button, or run:",
  // A missing serial port or container names itself in the heading; the hint
  // says what to check, and the raw text stays behind Details (#6631).
  "connection.heading.notFound.serial": "Serial port not found",
  "connection.hint.notFound.serial":
    "Check that the device is plugged in and the port name is correct.",
  "connection.heading.notFound.docker": "Container not found",
  "connection.hint.notFound.docker":
    "No container with this name exists. Check the name, or start its Compose project (for example with docker compose up -d).",
  "connection.hint.notFound.dockerNamed":
    "No container named “{name}” exists. Check the name, or start its Compose project (for example with docker compose up -d).",
  // A WSL distribution that was unregistered or renamed (#6991).
  "connection.heading.notFound.wsl": "WSL distribution not found",
  "connection.hint.notFound.wsl":
    "This WSL distribution is not installed on this computer. Choose an installed one in the connection's Distribution setting, or install it.",
  "connection.hint.notFound.wslNamed":
    "“{name}” is not installed on this computer. Choose an installed distribution in the connection's Distribution setting, or install it with:",
  // A WSL / Docker shell user the target does not have (#9507). Headed
  // "Couldn't start the shell"; the hint names the user.
  "connection.hint.userNotFound":
    "The shell's user does not exist. Fix the connection's User setting, or leave it blank for the default user.",
  "connection.hint.userNotFound.wslNamed":
    "“{distribution}” has no user “{user}”. Fix the connection's User setting, or leave it blank for the distribution's default user.",
  "connection.hint.userNotFound.dockerNamed":
    "The container has no user “{user}”. Fix the connection's User setting, or leave it blank for the image's default user.",
  // A serial port the OS will not open names itself, like a busy one; the
  // hint leads and the OS text stays behind Details (#8754).
  "connection.heading.permission.serial": "No permission to open the serial port",
  "connection.heading.permission.serialNamed": "No permission to open {port}",
  "connection.hint.permission.serial.linux":
    "On Linux, add your user to the dialout group and re-login:",
  // Only Linux gates serial ports behind a group (#1831). On Windows a port
  // held by another program is reported as "busy" by the backend (#4368), so a
  // permission error there is a genuine access-rights problem.
  "connection.hint.permission.serial.windows":
    "You do not have permission to access this port. Check the port's access rights or ask an administrator.",
  // A port another program holds is "busy", its own case (#7109, #8754).
  // {action} is the surface's retry button, Retry or the editor's Test (#9890).
  "connection.hint.permission.serial.macos":
    "You do not have permission to access this port. Check the port's access rights, then select “{action}”.",
  // A serial port another program or tab holds (#7109). The error detail
  // below the hint names the program where the platform can tell.
  "connection.heading.busy.serial": "Serial port in use",
  "connection.heading.busy.serialNamed": "{port} is in use",
  "connection.hint.busy.serial":
    "Another program is using this port. Close it, then select “{action}”.",
  "connection.heading.busy.serialTab": "Port already open in “{title}”",
  "connection.hint.busy.serialTab":
    "A serial port serves one session at a time. Switch to that tab, or close it and select “{action}”.",
  "connection.action.switchToTab": "Switch to tab",
  // The resting connect screen's last action (#8642), the same on every type.
  "connection.action.closeTab": "Close tab",
  // A connect that ran out of time, and one the user stopped (#8642).
  "connection.heading.timeout": "Timed out",
  "connection.heading.aborted": "Connection aborted",
  // A connect still pending after a while, worded for what it waits on
  // (#8642): a host, the container runtime, or a starting WSL distribution.
  // A local shell and a serial port get none, and none shows while a stage
  // still reports progress (an image pull) or while reconnecting.
  "connection.slow.host":
    "Taking longer than usual — the host may be slow to respond or unreachable.",
  "connection.slow.containerRuntime":
    "Taking longer than usual — the container runtime may be slow to respond.",
  "connection.slow.wsl":
    "Taking longer than usual — the distribution is starting. A first start can take a minute.",
  // TCP connect categories (#5183): the host / port is usually what is wrong.
  "connection.heading.refused": "Connection refused",
  "connection.heading.unreachable": "Host unreachable",
  "connection.heading.dns": "Host not found",
  "connection.hint.refused":
    "The host answered, but nothing is accepting connections on this port. Check the port number and that the service is running on the host.",
  "connection.hint.unreachable":
    "The host could not be reached. Check your network or VPN connection, and that the host is online and not blocked by a firewall.",
  "connection.hint.dns":
    "The host name could not be resolved. Check its spelling, and your DNS or VPN settings.",
  "connection.action.edit": "Edit connection",
  // A session never saved opens the editor as a new connection (#10235).
  "connection.action.editAsConnection": "Edit as connection…",
  // A rejected key sign-in copies the key's authorized_keys line (#7075).
  "connection.action.copyPublicKey": "Copy public key",
  "connection.publicKey.copied":
    "Public key copied. Add it to the server's ~/.ssh/authorized_keys.",
  // The one failure wording of every Copy public key (#8650); the reason follows.
  "connection.publicKey.copyFailed": "Couldn't copy the public key",
  "connection.action.openSettings": "Open Settings",
  // The user rejected the server's host key in the trust prompt (#5185).
  "connection.heading.hostKeyRejected": "You rejected the host key",
  "connection.hint.hostKeyRejected":
    "Review the key again once its fingerprint is confirmed with the server's administrator, or edit the connection if the host or port is wrong.",
  // The editor has no Review key button: its Test shows the key again, and
  // the host and port are fixed right there (#10096).
  "connection.hint.hostKeyRejected.test":
    "Confirm the key's fingerprint with the server's administrator, then select “{action}” to review it again. If the host or port is wrong, fix it here.",
  "connection.action.reviewKey": "Review key",
  // A host key marked revoked in known_hosts, refused without a prompt
  // (#7818): nothing to review, nothing a retry changes.
  "connection.heading.hostKeyRevoked": "This server's host key has been revoked",
  "connection.hint.hostKeyRevoked":
    "Your ~/.ssh/known_hosts marks this key as revoked, so termiHub does not connect. Ask the server's administrator which key the server uses now.",
  // The refused key on that screen, to send to the administrator (#7859).
  "connection.refusedKey.type": "Key",
  "connection.refusedKey.fingerprint": "Fingerprint",
  // The user rejected an RDP server's certificate in the trust prompt (#6590).
  "connection.heading.certificateRejected": "You rejected the certificate",
  "connection.hint.certificateRejected":
    "Review the certificate again once its fingerprint is confirmed with the server's administrator, or edit the connection if the host or port is wrong.",
  "connection.hint.certificateRejected.test":
    "Confirm the certificate's fingerprint with the server's administrator, then select “{action}” to review it again. If the host or port is wrong, fix it here.",
  "connection.action.reviewCertificate": "Review certificate",
  // A failed TLS handshake, a missing or damaged RDP helper and a server
  // offering no usable security type (#6590).
  "connection.heading.tlsFailed": "The secure connection could not be set up",
  "connection.hint.tlsFailed":
    "The TLS handshake with the server failed. Check the connection's security setting, and that the server allows TLS connections.",
  "connection.hint.tlsFailed.vnc":
    "The server's certificate was not accepted, or the TLS handshake failed. Check the connection's TLS verification and CA bundle: the CA must have issued the server's certificate, and the TLS server name must match it.",
  "connection.heading.helperUnavailable": "termiHub's RDP component is missing or damaged",
  "connection.hint.helperUnavailable":
    "termiHub can't start its RDP component, so it can't open remote desktops. Reinstall termiHub.",
  "connection.heading.securityUnsupported": "The server's security type isn't supported",
  "connection.hint.securityUnsupported":
    "The server only offers sign-in or encryption methods termiHub doesn't support. Ask its administrator to enable a supported one.",
  // An RDP server that refused the protocols the Security setting offered
  // (#7108): what to set instead, by the setting that was refused.
  "connection.hint.securityUnsupported.rdpNla":
    "The server doesn't accept Network Level Authentication (NLA). Set Security to Auto or TLS, or turn on NLA on the server.",
  "connection.hint.securityUnsupported.rdpTls":
    "The server requires Network Level Authentication (NLA). Set Security to Auto or NLA.",
  "connection.hint.securityUnsupported.rdp":
    "The server accepts neither TLS nor NLA, only older or other security termiHub doesn't support. Ask its administrator to allow TLS or NLA. Details shows what the server asked for.",
  "connection.hint.securityUnsupported.vnc":
    "The VNC server only offers sign-in or encryption methods termiHub doesn't support. Enable VNC password authentication or VeNCrypt with TLS or X.509 on the server.",
  // Docker attach to a stopped container, and Docker / Podman not running
  // (#6588).
  "connection.heading.notRunning": "Container not running",
  "connection.hint.notRunning.docker":
    "The container exists but is stopped. termiHub can start it and connect.",
  "connection.hint.notRunning.dockerNamed":
    "The container {name} exists but is stopped. termiHub can start it and connect.",
  // A Compose service whose containers are all stopped (#9503).
  "connection.heading.notRunning.composeService": "Compose service not running",
  "connection.hint.notRunning.composeServiceNamed":
    "The Compose service {name} exists but is stopped. termiHub can start it and connect.",
  // A new-container connect that could not get its image (#8754).
  "connection.heading.imageUnavailable": "Couldn't get the image",
  "connection.heading.imageUnavailableNamed": "Couldn't get image “{image}”",
  "connection.hint.imageUnavailable":
    "Check the image name and tag. For a private registry, sign in first with {login}, then select “{action}”.",
  "connection.heading.runtimeUnavailable": "Docker is not running",
  "connection.hint.runtimeUnavailable": "Docker (or Podman) is not running. Start it and retry.",
  // The failure screen names the runtime the connection uses (#6993).
  "connection.heading.runtimeUnavailable.podman": "Podman is not running",
  "connection.heading.runtimeUnavailable.auto": "Docker or Podman is not running",
  "connection.hint.runtimeUnavailable.docker":
    "termiHub can't reach Docker. Start Docker, then retry.",
  "connection.hint.runtimeUnavailable.podman":
    "termiHub can't reach Podman. Start Podman, then retry.",
  "connection.hint.runtimeUnavailable.podmanMachine":
    "termiHub can't reach Podman. On this computer Podman runs in a virtual machine; start it, then retry:",
  "connection.hint.runtimeUnavailable.auto":
    "termiHub can reach neither Docker nor Podman. Start the one you use, then retry.",
  "connection.hint.runtimeUnavailable.autoMachine":
    "termiHub can reach neither Docker nor Podman. Start the one you use, then retry. To start Podman's virtual machine:",
  // Start container and connect, and a start the engine refused (#6993).
  "connection.action.startContainer": "Start container and connect",
  "connection.action.startService": "Start service and connect",
  "connection.heading.startFailed": "Couldn't start the container",
  "connection.hint.startFailed.docker":
    "The container engine refused to start the container. Its reply is below.",
  // The container picker when the engine can't be reached (#6993).
  "connection.containerList.unavailable": "{heading}. You can still type {fallback}.",
  "connection.containerList.stopped": "Stopped",
  "connection.containerList.stoppedPicked":
    "Stopped. termiHub offers to start it when you connect.",
  "combobox.showSuggestions": "Show suggestions for {label}",
  // The one detected-target picker (#9505).
  "targetPicker.default": "default",
  "targetPicker.details": "Details",
  "targetPicker.notListed": "{value} (not found)",
  // An unusable SSH key, no shared SSH algorithm, a refusing proxy and a
  // refused shell (#6589).
  "connection.heading.keyUnusable": "The SSH key file can't be read",
  "connection.hint.keyUnusable":
    "termiHub can't load {path}: it is unreadable or in a format termiHub can't load. Check the key path in the connection. If the key uses an old encryption, re-encrypt it in the current format:",
  // A blank Key path whose default keys exist but none could be offered
  // (#7899, #7900): Details says why for each.
  "connection.hint.keyUnusable.defaults":
    "The Key path is empty, and none of the default keys (~/.ssh/id_rsa, ~/.ssh/id_ecdsa, ~/.ssh/id_ed25519) could be used. Details says why. Pick the key this server knows in the connection; termiHub then asks for its passphrase if it has one.",
  // A key file that does not exist (#7900): the fix is the key path, never
  // a re-encryption.
  "connection.heading.keyMissing": "SSH key file not found",
  "connection.hint.keyMissing":
    "termiHub looked for {path}. Pick the key this server knows in the connection.",
  "connection.hint.keyMissing.defaults":
    "The Key path is empty, so termiHub looked for ~/.ssh/id_rsa, ~/.ssh/id_ecdsa and ~/.ssh/id_ed25519. None of them exists. Pick the key this server knows in the connection.",
  "connection.heading.noCommonAlgorithm": "termiHub and the server share no SSH algorithm",
  "connection.hint.noCommonAlgorithm":
    "The server only offers key-exchange, cipher or host-key algorithms termiHub doesn't support. It is likely too old or locked down; ask its administrator to enable a current algorithm, or update its firmware.",
  "connection.heading.proxyFailed": "The proxy refused the connection",
  "connection.hint.proxyFailed":
    "The SOCKS or HTTP proxy turned the connection down or rejected its sign-in. Check the proxy's host, port, user name and password, and that it allows connections to this server.",
  "connection.heading.shellRefused": "Signed in, but the server did not start a shell",
  "connection.hint.shellRefused":
    "The server accepted the sign-in but refused a terminal for this account, for example because of a restricted account, a forced command or a session limit. Ask the server's administrator; the server's reply is under Details.",
  // A local shell that cannot start (#6749): "start" / "shell" wording, not
  // "connection". The hint says what is wrong, then where to fix it.
  "connection.heading.shellStart": "Couldn't start the shell",
  "connection.hint.notFound.local": "termiHub could not find {program}.",
  "connection.hint.permission.local":
    "termiHub can't run {program}: it is not an executable program.",
  "connection.hint.shellProgram.default": "the default shell",
  "connection.hint.shellFix.connection": "Check the Shell setting of this connection.",
  "connection.hint.shellFix.default": "Check the default shell in Settings ▸ General.",
  "connection.hint.shellFix.named": "Check the path, or choose another shell.",
  // A session another termiHub took over (#7168): the tab's status
  // mark and the notice above the terminal. "another termiHub", never
  // "another desktop" (#7127).
  "terminal.evicted.status": "Taken over by another termiHub",
  "terminal.evicted.heading": "Taken over by another termiHub",
  // A session another window of this app took over (#3368): the tab's
  // status mark names the window, as its pane does (#8641).
  "terminal.evicted.windowStatus": "Taken over by {window}",
  // The tab's status mark for a lost session and a reattach (#8641), in the
  // words of the pane's heading.
  "terminal.sessionLost.status": "Session lost",
  "terminal.restoring.status": "Restoring session",
  // A tab that waits for something outside it (#9390): the mark's word, and
  // its name while the session waits for its agent, as the pane says. A tab
  // waiting for its serial device is named by drop.deviceWait.heading.
  "terminal.waiting.status": "Waiting",
  "terminal.waitingForAgent.status": "Waiting for agent",
  "terminal.evicted.detail": "This session is still running, but another termiHub now controls it.",
  // Every place that says a session is taken over says how to get it back in
  // the words of the Reclaim button (#8696): the notice, the tab mark and the
  // toast of both take-over variants share this one sentence.
  "terminal.evicted.paused": "Input and resize are paused here until you reclaim it.",
  // The same notice when another window of this app took the session over
  // (#3368, #8644): `{window}` is that window's name.
  "terminal.windowEvicted.heading": "Taken over by another window",
  "terminal.windowEvicted.detail":
    "This session is still running, but {window} is now controlling it.",
  // The toast a window gets when another window takes its session over.
  "terminal.windowEvicted.toast": "This session was taken over by another window.",
  // The tab mark's tooltip (#8696): the pointer shortcut it offers.
  "terminal.evicted.focusWindow": "Click to focus that window.",
  // The taken-over notice's actions (#8644).
  "terminal.evicted.reclaim": "Reclaim",
  "terminal.evicted.closeTab": "Close tab",
  // The dismiss "x" of every session notice (#8644): the notice goes, the
  // scrollback stays.
  "terminal.notice.dismiss": "Dismiss and view scrollback",
  // A local shell that started in home because its starting directory is
  // missing (#6757): the strip above the terminal.
  "terminal.directoryFallback.heading": "Starting directory not found",
  "terminal.directoryFallback.detail":
    "{missing} does not exist, so the shell started in {startedIn}.",
  "terminal.directoryFallback.defaultDirectory": "the default directory",
  "terminal.directoryFallback.editConnection": "Edit connection",
  "terminal.directoryFallback.editWorkspace": "Edit workspace",
  "terminal.directoryFallback.dismiss": "Dismiss starting directory notice",
  // The way out of a focused terminal (#8497): the input's accessible
  // description and the first-focus chip. Keys follow any rebinding.
  "terminal.leaveKeys.description": "Press {next} to move to the next area, {prev} to go back.",
  "terminal.leaveKeys.descriptionNext": "Press {next} to move to the next area.",
  "terminal.leaveKeys.descriptionPrev": "Press {prev} to move to the previous area.",
  "terminal.leaveKeys.hint": "{key} leaves the terminal",
  // An F-key on a Mac keyboard takes fn unless the user changed that (#9411).
  "terminal.leaveKeys.hintFn": "{key} leaves the terminal (hold fn on a laptop keyboard)",
  "terminal.leaveKeys.fnNote": "On a laptop keyboard, hold fn with the F-key.",
  // A program in the terminal turned mouse reporting on (#8831): the one-time
  // chip naming the selection modifier and the menu. {select} is "Alt+drag" on
  // macOS (the Option key; German Macs print "alt" on it), "Shift+drag" elsewhere.
  "terminal.mouseMode.hint":
    "This program uses the mouse. {select} selects text, Shift+right-click opens the menu.",
  // SSH agent forwarding on, but no local agent runs (#6966): the strip above
  // the terminal.
  "terminal.agentForwarding.heading": "Agent forwarding is on, but no SSH agent is running",
  "terminal.agentForwarding.detail":
    "Your keys were not forwarded, so onward SSH from this host cannot use them.",
  "terminal.agentForwarding.setUp": "Set up SSH agent",
  "terminal.agentForwarding.dismiss": "Dismiss agent forwarding notice",
  // ModemManager may open a serial port right after it (re)connects and take
  // the first bytes (#7497): the note above the terminal.
  "terminal.serialAdvisory.heading": "ModemManager may swallow input right after connecting",
  "terminal.serialAdvisory.detail":
    "ModemManager runs on {host} and probes {port} each time it connects or reconnects. What you type in the first seconds may get no answer. A udev rule tells it to leave the port alone.",
  "terminal.serialAdvisory.hostLocal": "this computer",
  "terminal.serialAdvisory.hostAgent": "the agent's host",
  "terminal.serialAdvisory.showFix": "Show how to fix",
  "terminal.serialAdvisory.dismiss": "Dismiss ModemManager notice",
  // A telnet auto-login that was rejected or timed out (#8752): the strip
  // above the terminal. The session stays open for a manual sign-in.
  "terminal.autoLogin.rejected.heading": "Auto-login was rejected",
  "terminal.autoLogin.rejected.detail":
    "The device asked for the login again after termiHub sent the password. Nothing was sent again, so you can sign in by hand.",
  "terminal.autoLogin.noLoginPrompt.heading":
    "Auto-login stopped: no login prompt within {seconds} s",
  "terminal.autoLogin.noPasswordPrompt.heading":
    "Auto-login stopped: no password prompt within {seconds} s",
  "terminal.autoLogin.timedOut.detail":
    "The session is open, so you can sign in by hand. If the device asks with other words, add them to the prompt patterns.",
  "terminal.autoLogin.lastOutput": "Last line from the device: {line}",
  "terminal.autoLogin.editConnection": "Edit connection",
  "terminal.autoLogin.dismiss": "Dismiss auto-login notice",
  "connection.details.show": "Details",
  "connection.details.copy": "Copy error",
  "connection.details.copied": "Error copied to clipboard",

  // ── Credential re-entry on an auth failure (terminal overlays, #3089) ───
  "credentialReentry.open": "Update credentials",
  "credentialReentry.target": "New credentials for {target}",
  "credentialReentry.password.label": "Password",
  // RDP only (#6933): a rejected sign-in may be a wrong user name or domain.
  "credentialReentry.username.label": "User name",
  "credentialReentry.domain.label": "Domain",
  "credentialReentry.domain.hint": "Leave empty for a local account or a user@domain name.",
  "credentialReentry.domain.hintSaved":
    "Leave empty for a local account or a user@domain name. A changed user name or domain is saved to the connection once sign-in succeeds.",
  "credentialReentry.passphrase.label": "Key passphrase",
  "credentialReentry.passphrase.hint": "Leave empty if the key has no passphrase.",
  "credentialReentry.keyPath.label": "Private key file",
  "credentialReentry.keyPath.agentHint": "A path on the agent host.",
  // The Save box's label and hint are the connect prompt's
  // (passwordPrompt.save.* / replace.*, via saveSecretCopy, #10245).
  "credentialReentry.submit": "Reconnect",
  "credentialReentry.cancel": "Cancel",
  "credentialReentry.saveFailed":
    "Couldn't save the credential — it is used for this connection attempt only",
  "credentialReentry.saveFailed.locked":
    "Saved passwords stayed locked. Unlock them, or choose another option in Settings ▸ Passwords.",

  // ── Credential store read / save failures (#6964) ─────────────────────
  // Shown as the password prompt's notice when the store could not be read,
  // in the slot of "The saved password was rejected": only why it asks; the
  // prompt's description and Save box say the rest (#10237).
  "credentialRead.notice.accessDenied":
    "termiHub couldn't read the saved {secret} from {store} (access denied).",
  "credentialRead.notice.unavailable":
    "termiHub couldn't reach {store}, so the saved {secret} couldn't be read. Master password in Settings ▸ Passwords works without it.",
  "credentialRead.notice.locked":
    "The saved {secret} couldn't be read: saved passwords are locked.",
  "credentialRead.notice.failed": "termiHub couldn't read the saved {secret} from {store}.",
  // ── A shared credential that gives no secret (#9754) ────────────────
  // The password prompt's notice, in the slot of "The saved password was
  // rejected". {owner} is "connection" or "remote agent", {action} the label
  // of the notice's button that opens the editor.
  "sharedCredentialMissing.notice.notFound":
    "This {owner} uses a shared credential that no longer exists. Enter the {secret} for this connect, then choose another source in {action}.",
  "sharedCredentialMissing.notice.wrongKind":
    "The shared credential “{name}” holds a {held}, not a {secret}. Enter the {secret} for this connect, then choose another source in {action}.",
  "sharedCredentialMissing.notice.empty":
    "The shared credential “{name}” has no saved {secret}. Enter it for this connect, or set it in Settings ▸ Passwords.",
  "sharedCredentialMissing.owner.connection": "connection",
  "sharedCredentialMissing.owner.agent": "remote agent",
  "sharedCredentialMissing.action.openSharedCredentials": "Open shared credentials",
  // Settings ▸ Passwords, when the OS keychain cannot be reached. {store} is
  // this platform's store ("Windows Credential Manager", #7183) and {hint} its
  // next step.
  "credentialStore.osKeychain.unavailable":
    "termiHub can't reach {store}, so saved passwords can't be read or saved. {hint}",
  "credentialStore.osKeychain.useMasterPassword": "Use Master password instead",
  // Settings ▸ Passwords on a portable copy whose store is the system store
  // (#7200): those passwords stay on the host computer. {store} as above.
  "credentialStore.osKeychain.portable":
    "termiHub is running as a portable copy, but its passwords are in {store}, so they stay on this computer and don't travel with it.",
  // Title of the error toast when a secret could not be saved after its connect.
  "credentialSave.failed.title": "Couldn't save the {secret} for “{name}”",
  "credentialSave.failed.action": "Open Passwords settings",

  // ── Automation triggers (TriggerCard, #3791) ───────────────────
  "workflow.trigger.connections.empty": "No saved connections.",
  "workflow.trigger.onDisconnect.label": "On disconnect",
  "workflow.trigger.onDisconnect.connections": "Fire when a session ends for:",
  "workflow.trigger.onDisconnect.when": "Fire on",
  "workflow.trigger.onDisconnect.when.drop": "Unexpected drops only",
  "workflow.trigger.onDisconnect.when.userClose": "User closes only",
  "workflow.trigger.onDisconnect.when.any": "Any disconnect",
  "workflow.trigger.onDisconnect.hint":
    "Runs after the session has ended, so there is no terminal to type into: steps that send to the session fail. Use Run local process and Wait steps.",
  "workflow.trigger.onOutputMatch.label": "On output match",
  "workflow.trigger.onOutputMatch.connections": "Watch the output of:",
  "workflow.trigger.onOutputMatch.pattern": "Pattern",
  "workflow.trigger.onOutputMatch.patternPlaceholder": "e.g. Connection refused",
  "workflow.trigger.onOutputMatch.isRegex": "Regular expression",
  "workflow.trigger.onOutputMatch.cooldown": "Wait before it may start again (seconds)",
  "workflow.trigger.onOutputMatch.cooldownHint": "1 to 86400. Empty means 10.",
  "workflow.trigger.onOutputMatch.cooldownError": "Enter a cooldown from 1 to 86400 seconds.",
  "workflow.trigger.onOutputMatch.maxFires": "Runs at most",
  "workflow.trigger.onOutputMatch.maxFiresHint":
    "At most {count} times until the terminal disconnects. 1 to 100.",
  "workflow.trigger.onOutputMatch.maxFiresError": "Enter a whole number from 1 to 100.",
  "workflow.trigger.onOutputMatch.hint":
    "Matches the visible text (colors and other escape codes removed). Runs in the matching terminal, never while another automation is running.",
  "workflow.trigger.pattern.error.empty": "Enter the text to match.",
  "workflow.trigger.pattern.error.tooLong": "A pattern can be at most 256 characters long.",
  "workflow.trigger.pattern.error.invalidRegex": "This is not a valid regular expression.",
  "workflow.trigger.pattern.error.unsafeRegex":
    "Nested quantifiers such as (a+)+ and backreferences are not allowed, because they can make matching very slow.",

  // ── Scheduled runs: what to do with a closed connection (#3527, #6024) ──
  "schedule.closed.label": "If a connection is closed",
  "schedule.closed.connect": "Connect it",
  "schedule.closed.connectHint":
    "With saved credentials, without asking. Its tab closes afterwards.",
  "schedule.closed.skip": "Skip it",
  "schedule.closed.skipHint": "Runs only where a terminal is already open.",
  "schedule.closed.error": "Choose what to do with a closed connection.",
  "schedule.connect.help":
    "Connecting uses saved passwords, key files and the SSH agent, and only hosts whose key is already trusted. A connection that would need input (a password, a key passphrase, a one-time code, a new host key, or unlocking saved passwords) is skipped, and the list says why. Tabs opened for the run close when it ends; tabs that were already open stay open.",
  "schedule.details.title": "How connecting works",

  // ── Schedules: what will run, when, where, and what happened (#6024) ────
  "connection.deleted": "Deleted connection",
  "connection.deletedNamed": "Deleted connection “{name}”",
  "connection.deletedRemove": "Remove",
  "connection.deletedRemoveLabel": "Remove {name}",
  "schedule.group.label": "Group “{name}”",
  "schedule.group.deleted": "Deleted broadcast group",
  "schedule.gone.connections": "its connections were deleted",
  "schedule.gone.group": "its broadcast group was deleted",
  "schedule.gone.groupMembers": "its broadcast group has no connection left",
  "schedule.gone.automation": "its automation was deleted",
  "schedule.gone.pick": "All chosen connections were deleted. Pick another one.",
  "schedule.blocked": "Blocked · {reason}.",
  "schedule.run.stopped": "Stopped from the scheduled run “{name}”",
  "schedule.unattended.missing":
    "Blocked · on a schedule it asks for “{name}”, which has no default value. Give it one in the automation.",
  "schedule.unattended.defaults": "Does not ask, it uses the default values: {list}.",
  "schedule.unattended.emptyValue": "(empty)",
  "schedule.unattended.password":
    "It types “{command}”. If that asks for a password, nobody is there to enter it and the run cannot finish. Run it by hand instead.",
  "schedule.unattended.passwordWait":
    "It waits for a password question. Nobody is there to answer it, so the run cannot finish.",
  "schedule.unattended.waits":
    "Blocked · on a schedule step {step} waits for you. Choose another automation, or remove that step.",
  "schedule.skip.waits":
    "It stops to let you type in the terminal, and nobody is there on a schedule",
  "schedule.skip.noneOpen": "None of its connections was open",
  "schedule.skip.noneOpenSkip":
    "None of its connections was open, and the schedule is set to skip closed ones",
  "schedule.skip.missingValue":
    "It asks for “{name}”, which has no default value. Nobody is there to enter one",
  "schedule.onlyWhileOpen": "Runs only while termiHub is open and this computer is awake.",
  "schedule.missed.skip":
    "A run that is due while termiHub is closed or the computer sleeps is skipped.",
  "schedule.missed.once":
    "A run that is due while termiHub is closed or the computer sleeps is made up once, when both are back.",
  "schedule.state.off": "Off",
  "schedule.state.neverOn": "Off until you switch it on",
  "schedule.state.on": "On",
  "schedule.state.running": "Running now",
  "schedule.state.paused": "Paused",
  "schedule.state.next": "Next run {when}",
  "schedule.state.none": "No next run",
  "schedule.chip.next": "Next: “{name}” {when} on {targets}.",
  "schedule.chip.attempt": "{outcome}: “{name}” {when}.",
  "schedule.row.what": "{action} on {targets}",
  "schedule.row.whatPrefix": "{action} on",
  "schedule.action.deleted": "Deleted automation",
  "schedule.last.completed": "Last run completed ({when})",
  "schedule.last.partly": "Last run left some out: {reason} ({when})",
  "schedule.last.failed": "Last run failed: {reason} ({when})",
  "schedule.last.canceled": "Last run was stopped ({when})",
  "schedule.last.skipped": "Last run skipped: {reason} ({when})",
  "schedule.last.missed": "Last run missed: {reason} (due {when})",
  "schedule.last.unknownReason": "no reason recorded",
  "schedule.outcome.completed": "Completed",
  "schedule.outcome.partly": "Completed, some left out",
  "schedule.outcome.failed": "Failed",
  "schedule.outcome.canceled": "Stopped",
  "schedule.outcome.skipped": "Skipped",
  "schedule.outcome.missed": "Missed",
  "schedule.marker.attention": "A schedule did not run as planned",
  "schedule.menu.label": "More actions for {name}",
  "schedule.toggle.on": "Switch on {name}",
  "schedule.toggle.off": "Switch off {name}",
  "schedule.summary.next": "Next run: {when} on {targets}.",
  "schedule.summary.nextAfter": "Next run: {when}, on {targets}.",
  "schedule.summary.afterMinute": "1 minute after you switch it on",
  "schedule.summary.afterMinutes": "{count} minutes after you switch it on",
  "schedule.summary.whenOn": "When switched on: next run {when} on {targets}.",
  "schedule.summary.onNext": "On. Next run: {when} on {targets}.",
  "schedule.summary.cannot": "Blocked · it does not run on a schedule.",
  "schedule.summary.repair": "Choose a connection, or remove the schedule.",
  "schedule.missing.automationId": "an automation",
  "schedule.missing.connectionIds": "a connection",
  "schedule.missing.groupId": "a broadcast group",
  "schedule.missing.ifClosed": "what happens if a connection is closed",
  "schedule.missing.days": "a day",
  "schedule.missing.when": "when it runs",
  "schedule.missing.description": "a shorter description",
  "schedule.missing.targets": "a connection that still exists",
  "schedule.missing.pick": "an automation that may run here",
  "schedule.save.andSwitchOn": "Save and switch on…",
  "schedule.switchOn": "Switch on…",
  "schedule.repair": "Choose a connection",
  "schedule.repairHint": "Choose a connection from its menu.",
  "schedule.menu.switchOn": "Switch on",
  "schedule.menu.switchOff": "Switch off",
  "schedule.menu.runNow": "Run now…",
  "schedule.menu.stop": "Stop",
  "schedule.stop.elsewhere": "It runs in another window, or is still starting",
  "schedule.runNow.title": "Run “{name}” now?",
  "schedule.runNow.message": "It runs {action} on {targets} now, unattended, as the schedule does.",
  "schedule.runNow.accept": "Run now",
  "schedule.runNow.recorded": "History records it as your run.",
  "schedule.runNow.skips": "A connection that is not open now is skipped.",
  "schedule.editAutomation": "Edit the automation",
  "schedule.empty.purpose": "Schedule an automation to run it on saved connections at set times.",
  "schedule.needs.automation": "Make an automation first.",
  "schedule.needs.connection": "A schedule runs on saved connections. Save one first.",
  "schedule.newAutomation": "New automation",
  "schedule.newConnection": "New connection",
  "schedule.confirm.does": "What it types there ({steps}):",
  "schedule.short.localProcess": "it needs experimental features",
  "schedule.short.localPrograms": "local programs are off in Security",
  "schedule.short.waits": "a step waits for you",
  "schedule.short.missing": "it asks for a value",
  "schedule.next.missed":
    "Keep termiHub open and the computer awake at that time, or set “If a run is missed” to run it later.",
  "schedule.next.closed":
    "Open the connection before that time, or set “If a connection is closed” to connect it.",
  "schedule.summary.off": "Off until you switch it on in the list.",
  "schedule.summary.switchesOff":
    "Saving switches it off, because what it may do changes. Switch it on again in the list.",
  "schedule.summary.paused": "All schedules are paused.",
  "schedule.summary.skips": "Skipped where the connection is closed.",
  "schedule.saved.off": "Saved “{name}”, switched off",
  "schedule.saved.offHint": "Switch it on in the Schedules list.",
  "schedule.confirm.title": "Switch on “{name}”?",
  "schedule.confirm.message":
    "{rule}, termiHub runs “{action}” and types into every connected terminal of these connections, without asking:",
  "schedule.confirm.next": "First run: {when}.",
  "schedule.confirm.skips": "A connection that is closed at that time is skipped.",
  "schedule.confirm.gone": "Nothing will run: {reason}.",
  "schedule.confirm.foot": "You can switch it off, or pause all schedules, at any time.",
  "schedule.confirm.accept": "Switch on",
  "schedule.connect.confirm":
    "A connection that is closed is connected first, with saved credentials only and never asking. The tabs opened for the run close when it ends.",
  "schedule.connect.skip.target": "{target}: {reason}",
  "schedule.connect.skip.needsPassword": "needs a password",
  "schedule.connect.skip.needsPassphrase": "needs a key passphrase",
  "schedule.connect.skip.hostKey": "host key not trusted",
  // A host key revoked in known_hosts (#7818).
  "schedule.connect.skip.hostKeyRevoked": "host key revoked",
  "schedule.connect.skip.interactive": "needs interactive input (e.g. a one-time code)",
  "schedule.connect.skip.storeLocked": "saved passwords locked",
  "schedule.connect.skip.storeUnreadable":
    "the saved credential couldn't be read from {store}{reason}",
  "schedule.connect.skip.credentialRejected": "the saved credential was rejected",
  "schedule.connect.skip.agentTooOld": "agent too old for unattended connect",
  "schedule.connect.skip.agentDisconnected": "agent not connected",
  "schedule.connect.skip.notTerminal": "not a terminal connection",
  "schedule.connect.skip.unconfirmed":
    "changed elsewhere (a restore, an import or a synced file) and not confirmed here: open it once yourself",
  "schedule.connect.skip.missing": "the saved connection no longer exists",
  "schedule.connect.skip.cancelled": "the connect was cancelled",
  "schedule.connect.skip.failed": "could not connect: {error}",
  "schedule.connect.skip.notReady": "the terminal did not open in time",

  // ── The question before a local program runs (#1857, #6019) ─────────────
  "localProcess.title": "Run a local program?",
  "localProcess.imported.title": "Run a local program of an imported automation?",
  "localProcess.imported.lead":
    "“{name}” came from a file or a backup, or was changed outside termiHub. It wants to run this command on this computer. Allow it only if you know what it does.",
  "localProcess.imported.leadOther":
    "“{name}” wants to run this command on this computer. {imported} is part of it and came from a file or a backup, or was changed outside termiHub. Allow it only if you know what it does.",
  "localProcess.imported.leadOthers":
    "“{name}” wants to run this command on this computer. {imported} are part of it and came from a file or a backup, or were changed outside termiHub. Allow it only if you know what it does.",
  "localProcess.emptyArg": "(empty)",
  "localProcess.once": "Allow once",
  "localProcess.always": "Always allow",
  "localProcess.alwaysCommand": "Allow this command",
  "localProcess.alwaysAnyway": "Always allow anyway",
  "localProcess.back": "Back",
  "localProcess.note.program":
    "“Always allow” remembers this file, with any arguments, for every automation you made here; manage or revoke it later under Settings ▸ Local programs.",
  "localProcess.note.command":
    "“Allow this command” remembers exactly this command for this automation. It asks again when the program, its file or an argument changes.",
  "localProcess.note.nothing":
    "This command belongs to no saved automation, so it can only be allowed this time.",
  "localProcess.interpreter.title": "“{program}” runs whatever it is told to.",
  "localProcess.interpreter.text":
    "If you always allow {path}, every automation you made here may run any command on this computer through it, without asking. “Allow once” allows only this command, now.",

  // ── Connect-time password prompt (PasswordPrompt, #5617) ────────────────
  // Titled after the connection's real transport: a telnet password is not
  // an SSH one. Sentence case; the connection name sits on its own line.
  "passwordPrompt.title.password": "{transport} password",
  "passwordPrompt.title.keyPassphrase": "SSH key passphrase",
  // An inline jump host's password (#5656); schema field secrets use their
  // own field label instead.
  "passwordPrompt.title.jumpHost": "Jump host password",
  "passwordPrompt.connection": "Connection: {name}",
  "passwordPrompt.description.password": "Enter password for {target}",
  "passwordPrompt.description.keyPassphrase":
    "Enter the passphrase for the SSH key used by {target}",
  // The key's file name; the full path is the line's tooltip (#5838).
  "passwordPrompt.description.keyPassphraseWithPath":
    "Enter the passphrase for key {keyName}, used by {target}",
  // A telnet login (#5838): termiHub answers the server's login prompt, so the
  // user does not type the password again in the terminal.
  "passwordPrompt.description.telnet":
    "Enter the password for {target}. termiHub answers the server's login prompt for you.",
  "passwordPrompt.input.password": "{transport} password",
  "passwordPrompt.input.keyPassphrase": "SSH key passphrase",
  // A telnet password travels in clear text (#5749).
  "passwordPrompt.unencrypted": "Telnet sends this password unencrypted.",
  // Each line says one thing, once (#10237): the notice why the prompt asks,
  // the description for whom, the Save box what happens to the saved secret.
  "passwordPrompt.rejected.savedPassword": "The saved password was rejected.",
  "passwordPrompt.rejected.savedPassphrase": "The saved passphrase was rejected.",
  // The passphrase never reached a server: it does not unlock the key (#8841).
  "passwordPrompt.rejected.savedPassphraseWrong": "The saved passphrase doesn't unlock the key.",
  "passwordPrompt.rejected.typedPassword": "The password was rejected.",
  "passwordPrompt.rejected.typedPassphrase": "The passphrase doesn't unlock the key.",
  "passwordPrompt.rejected.shared":
    "The shared credential was rejected. Rotate it in Settings ▸ Passwords.",
  "passwordPrompt.save.password": "Save password",
  "passwordPrompt.save.passphrase": "Save passphrase",
  "passwordPrompt.save.hint": "Saved once the connection succeeds.",
  "passwordPrompt.replace.password": "Replace saved password",
  "passwordPrompt.replace.passphrase": "Replace saved passphrase",
  "passwordPrompt.replace.passwordHint": "Replaced once this password connects.",
  "passwordPrompt.replace.passphraseHint": "Replaced once this passphrase connects.",
  // Why Connect is off; shown only after an empty submit (#10237).
  "passwordPrompt.emptyReason.password": "Enter the password to connect.",
  "passwordPrompt.emptyReason.passphrase": "Enter the passphrase to connect.",

  // ── SSH keyboard-interactive prompt (#3371, #8843) ──────────────────────
  // The title is termiHub's own; the server's name and instructions are quoted
  // under the "says" label so they never read as termiHub asking.
  "kbdInteractive.title": "SSH authentication",
  "kbdInteractive.serverSays": "The server says:",
  // The server asked the same questions again: the last answer was rejected.
  "kbdInteractive.retry": "That answer was not accepted. Try again.",
  // The server asked new questions after an accepted round.
  "kbdInteractive.step": "Step {n}",
  // Why Continue is off: an empty answer would spend a sign-in attempt (#9316).
  "kbdInteractive.emptyReason": "Answer every field to continue.",

  // ── SSH host-key prompt: a host known under another key type (#7768) ─────
  // OpenSSH's "keys of a different type are already known for this host":
  // the changed-key dialog names the recorded type(s) and the presented one.
  "sshHostKey.otherType.lead":
    "Keys of a different type are already known for this host. The SSH server presented a key of a new type for:",
  // The lead says it once, and each fingerprint's label names its type, so the
  // changes list names only the presented one (#7819, #7860).
  "sshHostKey.otherType.presented": "The server now presents {type}.",
  // ── SSH host-key prompt: the old key is in ~/.ssh/known_hosts (#7819) ────
  // termiHub checks known_hosts first, so remembering the new key in termiHub
  // does not stop the prompt. Say so, and how to fix it.
  // The old key is in ~/.ssh/known_hosts (#7819). "Replace trusted key…"
  // rewrites that entry, only after a confirm that names the file, the host
  // and the old and new fingerprint (maintainer decision on #8252).
  "sshHostKey.knownHosts.acceptForHost": "Replace trusted key…",
  "sshHostKey.knownHosts.hint":
    "Verify the new fingerprint matches the one your server administrator reports. The old key is in your ~/.ssh/known_hosts: “Replace trusted key…” shows what changes in that file and asks before writing it.",
  "sshHostKey.knownHosts.copyNoun": "ssh-keygen command",
  "sshHostKey.knownHosts.replace.title": "Replace the key in known_hosts?",
  "sshHostKey.knownHosts.replace.message":
    "termiHub writes the new key for {host} into {file} in place of the old one, then connects. Other entries stay as they are.",
  "sshHostKey.knownHosts.replace.host": "Host",
  "sshHostKey.knownHosts.replace.oldKey": "Old key to replace ({type})",
  "sshHostKey.knownHosts.replace.newKey": "New key to write ({type})",
  "sshHostKey.knownHosts.replace.oldCopyNoun": "old fingerprint",
  "sshHostKey.knownHosts.replace.newCopyNoun": "new fingerprint",
  "sshHostKey.knownHosts.replace.file": "File",
  "sshHostKey.knownHosts.replace.backup": "The file as it is now is saved as {file}.old first.",
  "sshHostKey.knownHosts.replace.confirm": "Replace key in known_hosts",
  "sshHostKey.knownHosts.replace.nothing":
    "{file} has no entry termiHub can replace for this host. The old key may be in the system-wide known_hosts file.",
  "sshHostKey.knownHosts.replace.wildcard":
    "Line {lines} covers this host with a wildcard pattern, which termiHub never changes. Edit it yourself if it holds the old key.",
  "sshHostKey.knownHosts.replace.revoked":
    "Line {lines} of {file} marks a key for this host as revoked. termiHub never changes a revoked entry, so it does not replace the key. If the new key is right, edit the file yourself.",
  "sshHostKey.knownHosts.replace.manual":
    "To remove the old key yourself, run this command, then connect again:",
  // ── SSH host-key prompt: known_hosts trusts a CA for the host (#7769) ──
  // An @cert-authority line covers the host; termiHub does not verify host
  // certificates, so the plain key is checked and the user compares it.
  "sshHostKey.certAuthority.notice":
    "Your known_hosts trusts a certificate authority for this host, so its administrator uses SSH host certificates.",
  "sshHostKey.certAuthority.detail":
    "termiHub does not check host certificates yet. Compare the fingerprint with the one your administrator reports.",
  // ── SSH host-key prompt: "How do I check?" (#8844) ─────────────────────
  // A disclosure under the fingerprint with the ssh-keygen -lf command for the
  // presented key type, to run on the server and compare.
  "sshHostKey.check.summary": "How do I check?",
  "sshHostKey.check.run": "On the server, run:",
  "sshHostKey.check.compare":
    "It prints the key's SHA256: fingerprint. It must match the fingerprint above exactly.",
  "sshHostKey.check.copyNoun": "fingerprint command",
  // ── Trust prompts: replacing a changed identity (#10125) ────────────────
  // The shared TrustPrompt's changed-identity verdict and hint, for any
  // protocol ({noun}: key, certificate, …), so none drifts back to "Accept".
  "trustPrompt.changed.acceptForHost": "Replace trusted {noun}",
  "trustPrompt.changed.hint":
    "Verify the new fingerprint matches the one your server administrator reports. “Replace trusted {noun}” replaces the old {noun} for {host}, so you are not asked again.",
  // ── RDP certificate prompt: what changed and "How do I check?" (#10125) ──
  "rdpCert.changes.different": "The fingerprint is different from the certificate trusted before.",
  "rdpCert.changes.none": "The fingerprint matches none of the certificates trusted before.",
  "rdpCert.check.run": "On the RDP server, in PowerShell as administrator, run:",
  "rdpCert.check.compare":
    "It prints the certificate's sha256: fingerprint. It must match the fingerprint above exactly.",
  "rdpCert.check.copyNoun": "PowerShell command",
  // ── Unencrypted session marker (#5749) ───────────────────────────────────
  // A state badge on telnet tabs and in the status-bar telnet chip.
  "session.unencrypted.badge": "Unencrypted",
  "session.unencrypted.tooltip": "Telnet sends everything unencrypted, passwords included.",
  // The background-session chip (#1882): its words in the bar, and its tooltip
  // and accessible name (#7473, #7498).
  // "Background session", not "in background" (#7498): the session may be the
  // front tab; it is one because it outlives its tab.
  "statusBar.background.text.one": "1 background session",
  "statusBar.background.text.other": "{count} background sessions",
  "statusBar.background.label.one": "1 background session running — click to open Connections",
  "statusBar.background.label.other":
    "{count} background sessions running — click to open Connections",
  "statusBar.telnet.label": "Telnet: {endpoint}",
  "statusBar.telnet.labelNoHost": "Telnet",

  // ── Status-bar SSH, local-shell and lock chips (#5839) ───────────────────
  // The SSH chip names its trust and encryption and opens a details popover.
  "statusBar.ssh.trust.trusted": "host key trusted",
  "statusBar.ssh.trust.once": "host key trusted once",
  "statusBar.ssh.trust.pending": "host key not checked yet",
  "statusBar.ssh.ariaLabel": "SSH: {label}, encrypted, {trust}. Show connection security",
  "statusBar.ssh.encrypted": "Encrypted (SSH)",
  "statusBar.ssh.agentForwarded": "Agent forwarded",
  "statusBar.ssh.down": "Not connected",
  "statusBar.ssh.hostKey.pending": "Not checked yet (still connecting)",
  "statusBar.ssh.row.endpoint": "Host",
  "statusBar.ssh.row.encryption": "Encryption",
  "statusBar.ssh.row.integrity": "Integrity",
  "statusBar.ssh.row.keyExchange": "Key exchange",
  "statusBar.ssh.row.hostKeyAlgorithm": "Host key algorithm",
  "statusBar.ssh.row.auth": "Signed in with",
  "statusBar.ssh.row.hostKey": "Host key",
  "statusBar.ssh.title": "Connection security",
  "statusBar.ssh.manageTrust": "Manage trusted host keys",
  "statusBar.local.tooltip": "Local shell: {shell}",
  "statusBar.local.startDir": "Starts in {dir}",
  "statusBar.local.unknownShell": "Local shell",
  // OS keychain indicator (#7074): working, and unreachable (needs attention, #6901).
  // {name} is the store's short name ("Keychain", "Credential Manager",
  // "Keyring") and {store} its name in a sentence (#7183).
  "statusBar.keychain.label": "{name}",
  "statusBar.keychain.title": "Passwords are saved in {store}",
  "statusBar.keychain.unavailable": "{name} unavailable",
  "statusBar.keychain.unavailableTitle":
    "termiHub can't reach {store}, so saved passwords can't be read or saved. Click to open Settings ▸ Passwords.",

  // ── Master-password auto-lock, said where it matters (#10128) ──────────
  // The store locks itself after the auto-lock timeout, so no copy promises
  // "once per session". {duration} is e.g. "15 minutes" or "1 hour".
  "savedPasswords.autoLock.askAfter":
    "termiHub asks for the master password when you start termiHub and again after {duration} without use (Settings ▸ Passwords ▸ Auto-lock timeout).",
  "savedPasswords.autoLock.askAtStart":
    "termiHub asks for the master password when you start termiHub.",
  "savedPasswords.unlock.description":
    "termiHub has saved passwords that are encrypted with your master password.",
  "savedPasswords.unlock.lockedIdle": "Saved passwords locked after {duration} without use.",
  // The status-bar chip (#10128): the key glyph in both storage modes, and a
  // menu like the other chips; a click never locks by itself.
  "statusBar.passwords.locked": "Passwords locked",
  "statusBar.passwords.unlocked": "Passwords unlocked",
  // No master password yet, e.g. after Forgot master password reset the store
  // (#10167): the chip points to setting one up instead of claiming "unlocked".
  "statusBar.passwords.notSetUp": "Passwords not set up",
  "statusBar.passwords.setUp": "Set up master password…",
  "statusBar.passwords.menuLabel": "{state}. Show saved password options",
  "statusBar.passwords.lockNow": "Lock now",
  "statusBar.passwords.unlock": "Unlock…",
  "statusBar.passwords.lockedIdle": "Locked after {duration} without use",
  "statusBar.passwords.autoLockAfter": "Auto-lock: after {duration} without use",
  "statusBar.passwords.autoLockOff": "Auto-lock: off",
  "statusBar.passwords.settings": "Password settings…",

  // ── Saved passwords: the one name for the store (#8647) ────────────────
  // Every surface names the passwords and passphrases termiHub keeps
  // "saved passwords", as Settings ▸ Passwords does; never "credential
  // store" or "vault" (the guard in catalog.test.ts). A storage option is
  // named by its card: "OS Keychain", "Master password".
  "savedPasswords.unlock.title": "Unlock saved passwords",
  "savedPasswords.unlock.corrupted":
    "Your saved passwords are damaged and can't be unlocked. Remove them to start over — the old file is kept as a backup next to it.",
  "savedPasswords.reset.action": "Remove saved passwords",
  "savedPasswords.reset.pending": "Removing…",
  "savedPasswords.reset.confirmTitle": "Remove all saved passwords?",
  "savedPasswords.reset.done": "Saved passwords removed. Set a new master password to start over.",
  "savedPasswords.reset.doneKept":
    "Saved passwords removed. The old file was kept as {path}. Set a new master password to start over.",
  "savedPasswords.reset.failed": "Couldn't remove saved passwords",
  // After a reset (#9017): the toast's button opens the new master-password setup.
  "savedPasswords.reset.setUpAction": "Set master password",
  // The one wrong-master-password wording (#9017): unlock, biometric setup,
  // change master password and the reset restore all show it, keyed on the
  // backend's typed `wrongMasterPassword` kind. Word-for-word with the
  // backend's WRONG_MASTER_PASSWORD_MESSAGE.
  "savedPasswords.wrongMasterPassword": "Incorrect master password.",
  // Settings ▸ Passwords after "Remove saved passwords" (#9017).
  "savedPasswords.setUp.title": "Set a new master password",
  "savedPasswords.setUp.text":
    "Saved passwords were removed. Set a new master password to save passwords again.",
  // Restore a file kept by "Remove saved passwords" (#9017).
  "savedPasswords.resetRestore.label": "Passwords from before the reset",
  "savedPasswords.resetRestore.hint":
    "Removed on {when}. The old file was kept and opens with the old master password.",
  "savedPasswords.resetRestore.action": "Restore passwords from before the reset…",
  "savedPasswords.resetRestore.title": "Restore passwords from before the reset",
  "savedPasswords.resetRestore.note":
    "Enter the master password you used before the reset on {when}. The passwords are added to " +
    "the ones saved now. Nothing is changed until you confirm, and the old file is kept.",
  "savedPasswords.resetRestore.passwordLabel": "Old master password",
  "savedPasswords.resetRestore.passwordRequired": "Enter the old master password.",
  "savedPasswords.resetRestore.setUpFirst": "Set a new master password first, then restore.",
  "savedPasswords.resetRestore.storageOff":
    "Saving passwords is turned off. Choose where to save passwords first, then restore.",
  "savedPasswords.lock.command": "Lock saved passwords",
  "savedPasswords.lock.failed": "Couldn't lock saved passwords",
  "savedPasswords.autoLocked": "Saved passwords locked after inactivity",
  "savedPasswords.statusBar.label": "Saved passwords",
  "savedPasswords.locked": "Saved passwords are locked.",
  "savedPasswords.locked.settings":
    "Saved passwords are locked — you'll be asked to unlock them first.",
  "savedPasswords.connect.stayedLocked": "Connect canceled — saved passwords stayed locked.",
  "savedPasswords.duplicate.unreadable":
    "Saved passwords were locked or unavailable. Enter the password on first connect, or in Edit.",
  "savedPasswords.setupFailed": "Saving passwords couldn't be set up.",
  "savedPasswords.autoLock.hint": "Lock saved passwords after a period of inactivity.",
  "savedPasswords.section.title": "Saved passwords",
  "savedPasswords.section.description":
    "Choose where termiHub saves connection passwords, SSH key passphrases, and other secrets.",
  "savedPasswords.switch.action": "Switch to {mode}…",
  "savedPasswords.switch.none": "Stop saving passwords…",
  "savedPasswords.switch.chooseNone": "Don't save passwords",
  "savedPasswords.changeLater":
    "You can change this any time under Settings ▸ Passwords ▸ Saved passwords.",
  "savedPasswords.masterPassword.place": "termiHub (Master password)",
  "savedPasswords.masterPassword.description":
    "Encrypted by termiHub and locked with a master password you set. Backup & restore moves them to another computer.",
  "savedPasswords.masterPassword.status":
    "Saved passwords are encrypted with your master password (AES-256-GCM).",
  "savedPasswords.masterPassword.chosen": "Passwords will be stored in termiHub (Master password).",
  "savedPasswords.masterPassword.create": "Set master password",
  "savedPasswords.masterPassword.backupLink": "Passwords saved with your master password",
  "savedPasswords.list.locked": "Unlock saved passwords to see or delete them.",
  "savedPasswords.connections.locked":
    "Unlock saved passwords to see which connections have a saved password.",
  "savedPasswords.connections.removeMessage":
    "Their saved passwords and passphrases are deleted. The connection itself stays; its next connect asks for them again.",
  "savedPasswords.connections.leftovers.title": "Not used by any connection ({count})",
  "savedPasswords.connections.leftovers.description":
    "Left over from deleted or moved connections. termiHub no longer uses them.",
  "savedPasswords.connections.leftovers.forgetAll": "Forget all",
  "savedPasswords.connections.leftovers.forgetAllLabel":
    "Forget the saved secrets of all {count} unused entries",
  "savedPasswords.connections.leftovers.confirmTitle.one": "Forget 1 unused saved secret entry?",
  "savedPasswords.connections.leftovers.confirmTitle.many":
    "Forget {count} unused saved secret entries?",
  "savedPasswords.connections.leftovers.confirmMessage":
    "No connection uses them, so nothing you connect to changes. This cannot be undone.",
  "savedPasswords.connections.leftovers.failed": "Couldn't forget {count} of the unused entries",
  "savedPasswords.connections.origin.deletedConnection": "Deleted connection",
  "savedPasswords.connections.origin.connectionFile": "Connection from a removed file",
  "savedPasswords.connections.origin.embeddedServer": "Removed embedded server",
  "savedPasswords.connections.origin.agentRemoteDesktop": "Remote desktop on a removed agent",
  "savedPasswords.connections.openLabel": "Open {name} in the editor",
  "savedPasswords.connections.editItem": "Edit connection…",
  "savedPasswords.connections.forgetItem": "Forget…",
  "savedPasswords.shared.removeDetail": "The saved secret is deleted.",
  "savedPasswords.shared.rotateItem": "Change secret…",
  "savedPasswords.shared.nameTaken": "A shared credential named {name} already exists.",
  "savedPasswords.shared.inUse.title": "{name} is in use",
  "savedPasswords.shared.inUse.body": "Switch these connections to another password source first:",
  "savedPasswords.shared.inUse.agent": "{name} (remote agent)",
  "savedPasswords.shared.inUse.close": "Close",
  "savedPasswords.shared.nameTakenReason": "Choose a name no other shared credential has.",
  "savedPasswords.saved.password": "Password saved",
  "savedPasswords.saved.passphrase": "Key passphrase saved",
  "savedPasswords.saved.secret": "Saved",
  "savedPasswords.sudo.hintLocked":
    "Saved once the file is saved. You unlock saved passwords first.",
  "savedPasswords.editor.unlockToClearPassword":
    "Not saved — unlock saved passwords to remove the cleared password.",
  "savedPasswords.editor.unlockToRemovePassword":
    "Not saved — unlock saved passwords to remove the saved password.",
  "savedPasswords.editor.unlockToKeepSecrets":
    "Not saved — unlock saved passwords to keep this connection's secrets.",
  "savedPasswords.editor.unlockToClearSecrets":
    "Not saved — unlock saved passwords to remove the cleared secrets.",
  "savedPasswords.editor.unlockToSavePassphrase":
    "Not saved — unlock saved passwords to save the key's passphrase.",
  // Names the menu item older termiHub versions had, so the user can find
  // the file they exported with it (allowlisted in catalog.test.ts).
  "savedPasswords.olderExport.hint":
    "Have a file from Export vault in an older termiHub? Restore the passwords in it here.",
  "savedPasswords.olderExport.searchDescription":
    "Restore the passwords in a file from Export vault in an older termiHub",
  "savedPasswords.olderExport.lead": "Have a file from Export vault in an older termiHub?",

  // ── Unlock dialog raised by a connect (UnlockDialog, #5684) ──────────────
  // Names the connection waiting on the unlock; several waiting connects
  // name the first and count the rest. {target} is "prod-db (SSH)".
  "unlockDialog.waiting.target": "{name} ({transport})",
  "unlockDialog.waiting.password": "Unlock to connect to {target} with its saved password.",
  "unlockDialog.waiting.passphrase": "Unlock to connect to {target} with its saved passphrase.",
  "unlockDialog.waiting.many.one":
    "Unlock to connect to {target} and {count} more connection with their saved credentials.",
  "unlockDialog.waiting.many.other":
    "Unlock to connect to {target} and {count} more connections with their saved credentials.",
  // A service start or a background read waiting on the unlock (#9318).
  // {name} is quoted: “share”.
  "unlockDialog.waiting.fileServer.password":
    "Unlock to start the file server {name} with its saved password.",
  "unlockDialog.waiting.tunnel.password":
    "Unlock to start the SSH tunnel {name} with its saved password.",
  "unlockDialog.waiting.tunnel.passphrase":
    "Unlock to start the SSH tunnel {name} with its saved passphrase.",
  "unlockDialog.waiting.background": "A background task needs a saved password.",
  "unlockDialog.waiting.background.passphrase": "A background task needs a saved passphrase.",
  "unlockDialog.waiting.background.short": "a background task",
  "unlockDialog.waiting.mixed": "Unlock for {first} and {count} more waiting on saved credentials.",
  "unlockDialog.waiting.mixedTarget.fileServer": "the file server {name}",
  "unlockDialog.waiting.mixedTarget.tunnel": "the SSH tunnel {name}",

  // ── Biometric unlock protection note (Settings ▸ Passwords, #5752) ──────
  // Shown only while unlock with Touch ID / Windows Hello is on. {method} is
  // the OS method label ("Touch ID").
  "biometricUnlock.note.appProtected":
    "Less secure: other apps running as you could read the unlock key.",
  "biometricUnlock.note.upgradePending":
    "It gets stronger protection the next time you unlock with {method}.",
  "biometricUnlock.note.osEnforced":
    "Protected by the operating system: the unlock key needs {method} every time.",
  // The conditions moved out of the toggle's hint into the note (#5876).
  "biometricUnlock.note.conditions":
    "Your master password keeps working. You need it again after you change it or your " +
    "{method} enrollment changes.",

  // ── A new secret typed twice (#8645): one wording for every dialog ─────
  // {noun} is what the secret is ("master password", "backup passphrase").
  "newSecret.label.new": "New {noun}",
  "newSecret.label.confirm": "Confirm {noun}",
  "newSecret.label.optional": "{label} (optional)",
  "newSecret.mismatch.password": "Passwords do not match.",
  "newSecret.mismatch.passphrase": "Passphrases do not match.",
  "newSecret.required.password": "Enter a password.",
  "newSecret.required.passphrase": "Enter a passphrase.",
  "newSecret.confirmMissing.password": "Type the password again to confirm it.",
  "newSecret.confirmMissing.passphrase": "Type the passphrase again to confirm it.",
  "newSecret.tooShort.password": "The password must be at least {min} characters.",
  "newSecret.tooShort.passphrase": "The passphrase must be at least {min} characters.",
  "newSecret.hint.empty": "Use at least {min} characters. A longer passphrase is stronger.",
  "newSecret.hint.short.one": "1 more character needed (at least {min}).",
  "newSecret.hint.short": "{count} more characters needed (at least {min}).",
  "newSecret.hint.met": "Meets the {min}-character minimum. A longer passphrase is stronger.",
  // The strength meter's lines; it never claims a minimum the dialog does not
  // enforce (#8645): below an enforced minimum the requirement hint shows.
  "newSecret.strength.repeated": "Avoid repeated characters — use several words.",
  "newSecret.strength.strong": "Strong passphrase.",
  "newSecret.strength.fair": "Fair — a longer passphrase (4+ words) is stronger.",
  "newSecret.strength.weak": "Weak — add more words or mix in digits and symbols.",

  // ── The secret that locks an export file (#8646) ─────────────────────
  // One name on the export, the import and the vault import side, so the
  // file's secret can be matched months later.
  "exportPassphrase.label": "Export passphrase",
  "exportPassphrase.noun": "export passphrase",
  "exportPassphrase.sameAsMaster":
    "The export passphrase must be different from your master password.",
  "exportPassphrase.wrong": "Wrong export passphrase. Please try again.",

  // ── Change master password (#8645) ──────────────────────────────────────
  "changeMasterPassword.current": "Current master password",
  "changeMasterPassword.currentRequired": "Enter your current master password.",
  // Said before the change while unlock with Touch ID / Windows Hello is on.
  "changeMasterPassword.biometric.note":
    "Changing the master password turns off unlock with {method}. Right after, " +
    "termiHub asks for {method} to turn it back on.",
  "changeMasterPassword.done": "Master password changed",
  "changeMasterPassword.done.biometricKept":
    "Master password changed. Unlock with {method} is still on.",
  "changeMasterPassword.done.biometricOff":
    "Master password changed. Unlock with {method} was turned off. Turn it on again in Passwords.",

  // ── Tunnels whose SSH connection was deleted (#2850) ────────────────────
  "tunnel.editor.missingConnection":
    "The SSH connection this tunnel used was deleted. Choose another SSH connection.",
  "tunnel.editor.type": "What it is for",
  "tunnel.editor.target.local": "What to reach",
  "tunnel.editor.target.remote": "What runs here",
  "tunnel.editor.target.remote.there": "What runs there",
  "tunnel.editor.target.port": "Its port",
  "tunnel.editor.target.port.placeholder": "e.g. 5432",
  "tunnel.editor.target.missing": "Enter what to reach, for example db.internal.",
  "tunnel.sentence.local.open": "It reaches what you enter above, through {server}.",
  "tunnel.name.remote": "Port {port} for {server}",
  "tunnel.hop.redundant": "Linked hop is now redundant.",
  "tunnel.hop.remove": "Remove hop",
  "tunnel.name.dynamic": "Browse through {server}",
  "tunnel.editor.name.placeholder.remote": "e.g. My web app",
  "tunnel.editor.name.placeholder.dynamic": "e.g. Office network",
  "tunnel.editor.server": "Through",
  "tunnel.editor.noServer": "No SSH connections available",
  "tunnel.editor.runOn": "Run on",
  "tunnel.editor.runsOn": "Runs on",
  "tunnel.editor.port.here": "Open it here on port",
  "tunnel.editor.port.there": "Open it there on port",
  "tunnel.editor.port.server": "Open it on the server on port",
  "tunnel.editor.name.placeholder": "e.g. Dev database",
  "tunnel.editor.description.placeholder": "One short line for the sidebar",
  "tunnel.editor.who.server": "Only {server} itself",
  "tunnel.editor.who.anyoneServer": "Anyone who reaches {server}",
  "tunnel.editor.who.oneServer": "Anyone who reaches one address of {server}",
  "tunnel.editor.letOthers": "Let others reach it",
  "tunnel.editor.bringHere": "Bring it to this computer",
  "tunnel.editor.broughtHere": "Its part on this computer",
  "tunnel.editor.bringHere.offline": "Agent {agent} is not connected. Connect it first.",
  "tunnel.editor.showPath": "Show path",
  "tunnel.editor.hidePath": "Hide path",
  "tunnel.editor.autoStart": "Start when termiHub starts",
  "tunnel.editor.startWithConnection": "Start when a session to {server} opens",
  "tunnel.editor.reconnect": "Reconnect when the connection drops",
  "tunnel.editor.start": "Start",
  "tunnel.editor.missing.target.local": "what to reach",
  "tunnel.editor.missing.target.remote": "what runs here",
  "tunnel.editor.missing.target.remote.there": "what runs there",
  "tunnel.editor.missing.server": "an SSH connection",
  "tunnel.warn.local": "{whom} can reach {target} with it. Nobody is asked for a password.",
  "tunnel.warn.remote":
    "{whom} can reach {target} from {machine}, if the SSH server allows it (OpenSSH: GatewayPorts).",
  "tunnel.warn.dynamic":
    "{whom} can browse through {server} with it. Nobody is asked for a password.",
  "tunnel.sentence.local": "It reaches {target} through {server}.",
  "tunnel.sentence.remote": "It reaches {target} from {machine}.",
  "tunnel.sentence.dynamic":
    "Set your browser's or system's proxy to SOCKS5, host {host}, port {port}. It then browses through {server}.",
  "tunnel.reach.serverOnly": "reachable only from the SSH server itself",
  "tunnel.reach.serverDecides":
    "the SSH server decides who reaches it (OpenSSH needs GatewayPorts for others)",
  "tunnel.editor.chooseSshConnection": "Choose an SSH connection",

  // ── SSH tunnel types in plain words (#6027) ─────────────────────────────
  // Read through `app/src/utils/tunnelTypeHelp.ts`. `{machine}` is the machine that
  // hosts the tunnel ("this computer" or "agent build-box"), the same name the
  // editor's endpoint lines use; the `.agent` variants replace "here".
  "tunnel.type.local.label": "Local",
  "tunnel.type.local.summary": "Reach something on the SSH server's side",
  "tunnel.type.local.lead": "Use something on the SSH server's side as if it ran here.",
  "tunnel.type.local.lead.agent":
    "Use something on the SSH server's side as if it ran on {machine}.",
  "tunnel.type.local.how":
    "Opens a port on {machine} and sends its traffic through SSH to a host and port the SSH server can reach.",
  "tunnel.type.local.example":
    "Example: a database only the SSH server can reach, at localhost:5432 on {machine}.",
  "tunnel.type.remote.label": "Remote",
  "tunnel.type.remote.summary": "Let the SSH server reach something here",
  "tunnel.type.remote.summary.agent": "Let the SSH server reach something on the agent's side",
  "tunnel.type.remote.lead": "Let the SSH server use something here.",
  "tunnel.type.remote.lead.agent": "Let the SSH server use something on {machine}'s side.",
  "tunnel.type.remote.how":
    "Opens a port on the SSH server and sends its traffic back through SSH to a host and port {machine} can reach.",
  "tunnel.type.remote.example":
    "Example: show a web app running on {machine} to someone logged in on the SSH server.",
  "tunnel.type.dynamic.label": "Dynamic",
  "tunnel.type.dynamic.summary": "SOCKS5 proxy through the SSH server",
  "tunnel.type.dynamic.lead": "Use the SSH server as a proxy for many destinations.",
  "tunnel.type.dynamic.how":
    "Opens a SOCKS5 proxy on {machine}. Programs set to use it connect from the SSH server.",
  "tunnel.type.dynamic.example": "Example: browse an internal network through the SSH server.",
  "tunnel.type.dynamic.example.agent":
    "Example: programs on {machine} reach an internal network through the SSH server.",

  // ── Credential store switch (Settings ▸ Passwords, #2839 / #3323 / #5629 / #5837) ──
  // Plain words and the option cards' names, never the internal mode names:
  // "saved passwords", "the macOS Keychain", "termiHub (Master password)" (#8647).
  // {store} is this platform's store in a sentence ("Windows Credential
  // Manager", "the Secret Service keyring") and {storeLabel} its card name
  // (#7183).
  "credentialSwitch.passwords.one": "{count} saved password",
  "credentialSwitch.passwords.other": "{count} saved passwords",
  "credentialSwitch.place.vault": "termiHub (Master password)",

  // Result shown in place under the option cards. {passwords} is
  // "2 saved passwords"; {target} and {previous} are places ("the macOS Keychain").
  "credentialSwitch.result.moved.toKeychain":
    "Moved {passwords} to {store}. The copies under your master password are kept.",
  "credentialSwitch.result.moved.toVault":
    "Moved {passwords} to termiHub (Master password). The copies in {store} are kept.",
  "credentialSwitch.result.using.keychain": "Passwords are now saved in {store}.",
  "credentialSwitch.result.using.vault": "Passwords are now saved in termiHub (Master password).",
  "credentialSwitch.result.moved.partial":
    "Moved {moved} of {total} saved passwords to {target}. {failed} could not be moved and stay in {previous}.",
  "credentialSwitch.result.moved.failed":
    "Nothing changed: none of your {passwords} could be moved to {target}. They stay in {previous}.",
  "credentialSwitch.result.stopped": "Stopped saving passwords.",
  "credentialSwitch.result.stopped.removed": "Stopped saving passwords. {passwords} removed.",
  "credentialSwitch.result.stopped.partial":
    "Stopped saving passwords. {removed} of {total} saved passwords removed; {failed} could not be removed from {previous}.",
  "credentialSwitch.result.stopped.failed":
    "Nothing changed: none of your {passwords} could be removed from {previous}, so termiHub keeps saving passwords there.",
  "credentialSwitch.result.remaining.title": "Still saved in {previous}:",

  // Progress shown on the confirm button and beside the cards while a switch
  // runs. {passwords} is "2 passwords".
  "credentialSwitch.progress.move": "Moving {passwords}…",
  "credentialSwitch.progress.moveUncounted": "Moving saved passwords…",
  "credentialSwitch.progress.delete": "Deleting {passwords}…",
  "credentialSwitch.progress.deleteUncounted": "Deleting saved passwords…",
  "credentialSwitch.progress.switch": "Switching…",
  "credentialSwitch.progress.count.one": "{count} password",
  "credentialSwitch.progress.count.other": "{count} passwords",

  // Confirmation before a switch that moves or deletes saved passwords. A
  // counted variant names how many; the uncounted one is used when the count
  // is unknown (locked saved passwords, or an OS keychain item older than termiHub's
  // key index). A switch with nothing saved needs no confirmation (#5837).
  "credentialSwitch.confirm.toKeychain.move.title": "Move {passwords} to {store}?",
  "credentialSwitch.confirm.toKeychain.moveUncounted.title": "Move saved passwords to {store}?",
  "credentialSwitch.confirm.toKeychain.move.text":
    "termiHub copies them into {store} and reads them from there. The copies under your master password stay on this computer, locked and unchanged. Switching back to Master password opens them again with the same password.",
  "credentialSwitch.confirm.toKeychain.move.action": "Move to {storeLabel}",
  "credentialSwitch.confirm.toKeychain.fresh.title": "Use {storeLabel}?",
  "credentialSwitch.confirm.toKeychain.fresh.text":
    "Passwords you save from now on are stored in {store}. Nothing is saved yet, so nothing is moved.",
  "credentialSwitch.confirm.toKeychain.fresh.action": "Use {storeLabel}",
  "credentialSwitch.confirm.toNone.title": "Stop saving passwords?",
  "credentialSwitch.confirm.toNone.text":
    "This permanently deletes the {passwords} in {source} and cannot be undone. You'll be asked for passwords each time you connect.",
  "credentialSwitch.confirm.toNone.textUncounted":
    "This permanently deletes every saved password in {source} and cannot be undone. You'll be asked for passwords each time you connect.",
  "credentialSwitch.confirm.toNone.action": "Delete saved passwords",
  "credentialSwitch.confirm.toMaster.move.title": "Move {passwords} to Master password",
  "credentialSwitch.confirm.toMaster.moveUncounted.title":
    "Move saved passwords to Master password",
  "credentialSwitch.confirm.toMaster.move.text":
    "Choose a strong password. termiHub copies your saved passwords from {store} and encrypts them with it. The copies in {store} are left in place.",
  "credentialSwitch.confirm.toMaster.move.action": "Move to Master password",
  "credentialSwitch.confirm.toMaster.fresh.title": "Set master password",
  "credentialSwitch.confirm.toMaster.fresh.text":
    "Choose a strong password to encrypt your credentials.",
  "credentialSwitch.confirm.toMaster.fresh.action": "Turn on master password",

  // ── Process kill signal menu (ProcessTablePanel, #3209) ─────────────────
  "process.signal.term": "SIGTERM — terminate (graceful)",
  "process.signal.kill": "SIGKILL — kill (force)",
  "process.signal.int": "SIGINT — interrupt",
  "process.signal.hup": "SIGHUP — hang up / reload",
  "process.signal.quit": "SIGQUIT — quit",
  "process.signal.stop": "SIGSTOP — pause",
  "process.signal.cont": "SIGCONT — resume",
  "process.signal.usr1": "SIGUSR1 — user-defined 1",
  "process.signal.usr2": "SIGUSR2 — user-defined 2",
  "process.kill.title": "Send signal to process?",
  "process.kill.message": "Send {signal} to “{name}” (pid {pid})?",
  "process.kill.signalLabel": "Signal",
  "process.kill.confirm": "Send {signal}",
  "process.kill.destructive.kill":
    "SIGKILL ends the process at once. It cannot clean up or save its work, and this cannot be undone.",
  "process.kill.destructive.stop":
    "SIGSTOP pauses the process until it receives SIGCONT. It cannot catch or ignore the signal.",
  "process.kill.windowsOnly":
    "Windows has no POSIX signals, so a local process can only be terminated. SIGTERM and SIGKILL both end it; the other signals are not available.",
  "process.kill.sent": "Sent {signal} to {name} (pid {pid})",
  // ── File manager integration (ShellIntegrationSettings, #5616, #5845) ──
  // One name for the feature everywhere: "Open in termiHub", the entry the user
  // sees in the right-click menu. `{place}` is the platform's file manager
  // (`fileManagerPlace`: Finder, File Explorer, your file manager), so the
  // status and its button say the same thing ("Not added to Finder" / "Add to
  // Finder"). The actions follow the registration state: nothing to update or
  // remove until the entry is added.
  "fileManagerIntegration.title": "Open in termiHub",
  "fileManagerIntegration.description":
    "Adds “Open in termiHub” to the right-click menu in {place}.",
  "fileManagerIntegration.status.registered": "Added to {place}",
  "fileManagerIntegration.status.notRegistered": "Not added to {place}",
  "fileManagerIntegration.action.install": "Add to {place}",
  "fileManagerIntegration.action.reinstall": "Update",
  "fileManagerIntegration.action.uninstall": "Remove from {place}",
  "fileManagerIntegration.toast.adding": "Adding “Open in termiHub” to {place}…",
  "fileManagerIntegration.toast.added": "Added “Open in termiHub” to {place}",
  "fileManagerIntegration.toast.addFailed": "Could not add it to {place}: {error}",
  "fileManagerIntegration.toast.removing": "Removing “Open in termiHub” from {place}…",
  "fileManagerIntegration.toast.removed": "Removed “Open in termiHub” from {place}",
  "fileManagerIntegration.toast.removeFailed": "Could not remove it from {place}: {error}",
  // The one-time offer (FileManagerOffer, #5753): the primary "Add to {place}"
  // sits next to "Not now"; after "Not now" a short note says where it lives.
  "fileManagerIntegration.offer.title": "Add “Open in termiHub” to {place}?",
  "fileManagerIntegration.offer.description":
    "Right-click any folder in {place} to open it in termiHub. You can also add it later in Settings ▸ Open in termiHub.",
  "fileManagerIntegration.offer.notNow": "Not now",
  "fileManagerIntegration.offer.later": "You can add it any time in Settings ▸ Open in termiHub.",
  "fileManagerIntegration.fallback.label": "When opening a folder",
  "fileManagerIntegration.fallback.hint": "Used when no quick-access entry matches the folder.",
  "fileManagerIntegration.fallback.picker": "Ask which session",
  "fileManagerIntegration.fallback.systemDefaultShell": "Open a new terminal",

  // ── Connection states: one word per state, everywhere (#6159) ──────────
  // The sidebar, tabs, the status bar, overlays and toasts all take these
  // (through app/src/utils/connectionStateCopy.ts); docs/copy-style.md has the spec.
  // A state word names the state (dots, tooltips, accessible names); a heading
  // is what an overlay, banner or toast says while it lasts.
  "connection.state.connecting": "Connecting",
  "connection.state.connected": "Connected",
  "connection.state.reconnecting": "Reconnecting",
  "connection.state.failed": "Connection failed",
  "connection.state.ended": "Session ended",
  "connection.state.notConnected": "Not connected",
  "connection.heading.connecting": "Connecting…",
  "connection.heading.reconnecting": "Reconnecting…",
  // A reconnect whose cause is known names it first (#7125).
  "connection.heading.reconnectingCause": "{cause} — reconnecting…",
  // A session that starts a shell (a local shell, WSL, a shell in a running
  // container) starts it rather than connecting to it (#8755).
  "connection.heading.startingTarget": "Starting {target}…",
  "connection.heading.restartingTarget": "Restarting {target}…",
  // A busy connect's headline follows its stepper (#5836, #9389): signing in
  // from the host key on, starting the shell at the last step.
  "connection.heading.signingInTarget": "Signing in to {target}…",
  "connection.heading.startingShellOn": "Starting shell on {target}…",
  "connection.heading.failed": "Connection failed",
  "connection.heading.ended": "Session ended",
  // The verbs, one per state: Abort a connect, Retry a failed one, Stop
  // reconnecting, Reconnect an ended session, Connect what is not connected.
  "connection.verb.connect": "Connect",
  "connection.verb.abort": "Abort",
  "connection.verb.retry": "Retry",
  // The connection editor's retry is its Test button: a failed Test's hint
  // names it in place of Retry (#9890).
  "connection.verb.test": "Test",
  "connection.verb.reconnect": "Reconnect",
  "connection.verb.stopReconnecting": "Stop reconnecting",

  // ── Dropped-session wording per transport (#5619, #5660, #5666) ─────────
  // A serial port has no shell or agent, and a network drop is not a process
  // exit: each transport says what actually happened.
  "drop.heading.serial": "Device disconnected — reconnecting…",
  "drop.heading.telnet": "Connection closed — reconnecting…",
  "drop.status.serial": "Device disconnected. Waiting for it to come back.",
  "drop.status.network": "The connection was lost. Reconnecting automatically.",
  // The reconnect strip's one-sentence note (#8040): what survives the drop,
  // then the typing clause (drop.note.typing), joined by "; ".
  "drop.note.serial": "Waiting for {port}",
  "drop.note.serialUnknownPort": "Waiting for the device",
  "drop.note.ssh": "Running programs are lost",
  "drop.note.telnet": "The remote state is not restored",
  "drop.note.agent": "The termiHub remote agent reattaches the session if it still runs",
  "drop.note.other": "Running programs are lost",
  // Keys typed while input is paused are dropped, never held (#9117).
  "drop.note.typing": "Input is paused: keys you press now are not sent.",
  "drop.separator.serial": "— device disconnected {time} —",
  "drop.separator.network": "— connection lost {time} —",
  // The user ended the link: a tab or agent Disconnect (#5959).
  "drop.separator.user": "— disconnected by you {time} —",
  // The user ended a local process (local, WSL, Docker shell): "End session" (#7077).
  "drop.separator.userLocal": "— ended by you {time} —",
  "drop.separator.remoteClosed": "— connection closed by server {time} —",
  "drop.separator.reconnected": "— reconnected {time} —",
  // After a reconnect the marker says what the new session lost (#5831).
  "drop.separator.reconnectedShell":
    "— reconnected {time} — new remote shell; running programs were lost",
  "drop.separator.reconnectedSession":
    "— reconnected {time} — new session; running programs were lost",
  // An agent tab that re-attached its own, still-running session (#5953).
  "drop.separator.resumed": "— reconnected {time} — session resumed —",
  // A local process is started again, not reconnected (#5955).
  "drop.separator.restarted": "— restarted {time} —",
  // A reconnect after the user ended the session (exit, Disconnect): nothing was lost (#7077).
  "drop.separator.newSession": "— new session {time} —",
  "drop.separator.reconnectedTelnet":
    "— reconnected {time} — new telnet session; the remote state was not restored",
  // ── Why Move left / Move right is off in a tab or tab-group menu (#9752) ──
  "tabMove.firstTab": "Already the first tab",
  "tabMove.lastTab": "Already the last tab",
  // Moves stop at the pinned boundary (#7060), like a drag.
  "tabMove.pinnedBoundary": "Pinned tabs stay before the others",
  "tabMove.firstGroup": "Already the first group",
  "tabMove.lastGroup": "Already the last group",
  // ── Serial line control (#6753): menu rows and scrollback markers ──────
  "serialLine.rtsFlowControlled": "Hardware flow control drives RTS",
  "serialLine.marker.break": "— break sent {time} —",
  "serialLine.marker.dtrOn": "— DTR on {time} —",
  "serialLine.marker.dtrOff": "— DTR off {time} —",
  "serialLine.marker.rtsOn": "— RTS on {time} —",
  "serialLine.marker.rtsOff": "— RTS off {time} —",
  "serialLine.marker.pulseDtr": "— DTR pulsed {time} —",
  "serialLine.failed": "Couldn't change the serial line",
  // A telnet tab's Send break (#9546).
  "sendBreak.failed": "Couldn't send the break",
  // A telnet tab's Are you there (#9570): the server's answer follows it.
  "telnetAyt.marker": "— are you there sent {time} —",
  "telnetAyt.failed": "Couldn't send Are you there",
  // ── Serial line settings summary (#9105) ───────────────────────────────
  "serialFraming.usual": "{frame}, no flow control (the usual setting)",
  "serialFraming.summary": "{frame}, {flow}",
  "serialFraming.flow.none": "no flow control",
  "serialFraming.flow.hardware": "hardware flow control (RTS/CTS)",
  "serialFraming.flow.software": "software flow control (XON/XOFF)",
  "serialFraming.flow.other": "{flow} flow control",
  // ── Serial baud rate (#6931): picker, live switch and save ─────────────
  "baudRate.custom": "Custom…",
  "baudRate.customLabel": "Custom baud rate (bit/s)",
  "baudRate.customPlaceholder": "e.g. 1843200",
  "baudRate.invalid": "Enter a positive whole number",
  "serialLine.baudRate": "Baud rate",
  "statusBar.serial.ariaLabel": "Serial {label} — change baud rate",
  "serialLine.baudRate.current": "Baud rate: {rate}",
  "serialLine.baudRate.custom": "Custom rate…",
  "serialLine.baudRate.save": "Save {rate} baud to the connection",
  "serialLine.baudRate.saved": "Saved {rate} baud to the connection",
  "serialLine.baudRate.saveFailed": "Couldn't save {rate} baud to the connection",
  "serialLine.baudRate.dialogTitle": "Custom baud rate",
  "serialLine.baudRate.dialogConfirm": "Switch",
  "serialLine.marker.baudRate": "— baud rate {rate} {time} —",
  // ── Serial local echo and line ending (#7110) ─────────────────────────
  "serialLine.localEcho.hint": "Show what you type; leave off if the device echoes",
  "serialLine.lineEnding.current": "Line ending: {ending}",
  "serialLine.lineEnding.cr": "CR",
  "serialLine.lineEnding.lf": "LF",
  "serialLine.lineEnding.crlf": "CR+LF",
  "serialLine.lineEnding.save": "Save the {ending} line ending to the connection",
  "serialLine.lineEnding.saved": "Saved the {ending} line ending to the connection",
  "serialLine.lineEnding.saveFailed": "Couldn't save the {ending} line ending to the connection",
  "serialLine.marker.lineEnding": "— line ending {ending} {time} —",
  // ── Serial port list and "port not found" picks (#6932) ──────────────────
  "serialPort.found.none": "No serial ports found — plug in a device",
  "serialPort.found.one": "1 port found",
  "serialPort.found.many": "{count} ports found",
  "serialPort.showList": "Show detected serial ports",
  "serialPort.newChip": "new",
  "serialPort.pick.heading": "Ports found now",
  "serialPort.pick.use": "Use {port}",
  "serialPort.pick.sameDevice": "Same device",
  "serialPort.pick.save": "Save the chosen port to the connection",
  "serialPort.pick.saved": "Saved {port} to the connection",
  "serialPort.pick.saveFailed": "Couldn't save {port} to the connection",
  "drop.overlay.scrollbackKept": "Scrollback is kept.",
  // ── The agent setup tab's end strip (#7326) ──────────────────────────────
  // The retry of a setup that failed, was cancelled or has an unknown outcome.
  "agentSetup.strip.setUpAgain": "Set up again",
  // ── The agent setup dialog's failure steps (#8519) ───────────────────────
  // A rejected sign-in is fixed in the agent's settings.
  "agentSetup.failure.editAgent": "Edit agent…",
  // No write access on the host: pick a path in the home folder.
  "agentSetup.failure.changePath": "Change install path",
  // An installed agent on its way up: {state} is a connection.state.* word.
  "agentSetup.strip.agentState": "“{agent}”: {state}.",
  // The heading of an installed agent that is not up (#7622): {state} is the
  // agent row's word, so the heading never reads as plain success.
  "agentSetup.strip.installedState": "Agent installed · {state}",
  // ── Why a session ended: one cause line everywhere (#5831) ──────────────
  "drop.cause.user": "You disconnected this session.",
  "drop.cause.userLocal": "You ended this session.",
  // The tab menu item that ends a session (#7077): a local process is ended, a link disconnected.
  "drop.menu.endSession": "End session",
  "drop.menu.disconnect": "Disconnect",
  "drop.cause.ended": "The session ended normally.",
  "drop.cause.endedCode": "The session ended normally (exit code {code}).",
  // Its server sent no status that is the shell's (#5995): no "normally".
  "drop.cause.shellEnded": "The session ended.",
  "drop.cause.exited": "The process exited with code {code}.",
  "drop.cause.server": "The server closed the connection.",
  "drop.cause.serverEnded": "The server ended the session.",
  "drop.cause.timeout": "The connection timed out.",
  "drop.cause.network": "The network connection was lost.",
  "drop.cause.device": "The device {device} was disconnected.",
  "drop.cause.deviceUnknown": "The device was disconnected.",
  "drop.cause.lost": "The connection was lost.",
  // The same causes naming the host (#8478), for a remote desktop's ended hero.
  "drop.cause.userHost": "You disconnected from {host}.",
  "drop.cause.serverEndedHost": "{host} ended the session.",
  "drop.cause.lostHost": "The connection to {host} was lost.",
  // ── Session-end notice headings and actions (#5910) ────────────────────
  // A process that exits is not a lost connection, and a local process is
  // restarted, not reconnected. An ended session's heading and its Reconnect
  // are the connection-state words (connection.heading.ended, #6159).
  "drop.end.exited": "Process exited (code {code})",
  "drop.end.exitedNoCode": "Process exited",
  // A shell that exited right after it started never started (#8753): the
  // hint names the program and where to fix it.
  "drop.shellStart.dockerNamed":
    "“{program}” is not in this container, or cannot run there. Leave Shell empty for Auto (bash, else sh), or choose another.",
  "drop.shellStart.docker":
    "The container's shell stopped as soon as it started. Check the image, or set a Shell for this connection.",
  // A Docker shell set to run as a user that stopped at once (#9507): most
  // often the container has no such user.
  "drop.shellStart.dockerUser":
    "The shell couldn't start as “{user}”: the container may have no such user. Fix the User setting, or leave it blank for the image's default user.",
  "drop.shellStart.wslNamed":
    "The default shell of “{distribution}” stopped as soon as it started. Fix it inside the distribution, or choose another distribution.",
  "drop.shellStart.wsl":
    "The distribution's default shell stopped as soon as it started. Fix it inside the distribution, or choose another distribution.",
  "drop.shellStart.localNamed":
    "“{program}” stopped as soon as it started: it is missing, cannot run or is not a shell. Check the Shell setting of this connection.",
  "drop.shellStart.localUnsaved":
    "“{program}” stopped as soon as it started: it is missing, cannot run or is not a shell. Check the path, or choose another shell.",
  "drop.shellStart.localDefault":
    "The default shell stopped as soon as it started. Check the default shell in Settings ▸ General.",
  // A shell that ended with code 0 right after it started (#8846).
  "drop.shellStart.cleanNamed":
    "“{program}” ended as soon as it started (code 0). It may not be an interactive shell.",
  "drop.shellStart.cleanDefault":
    "The default shell ended as soon as it started (code 0). It may not be an interactive shell.",
  "drop.shellStart.clean":
    "The shell ended as soon as it started (code 0). It may not be an interactive shell.",
  "drop.shellStart.changeDefaultShell": "Change default shell",
  "drop.end.device": "Device disconnected",
  "drop.end.restart": "Restart",
  // One Enter hint for the strip and the view-mode banner (#5955).
  "drop.end.enterReconnect": "Press Enter to reconnect.",
  "drop.end.enterRestart": "Press Enter to restart.",
  // A failed reconnect's strip retries on Enter, as its Retry button does (#8496).
  "drop.end.enterRetry": "Press Enter to retry.",
  // "Session lost" starts a new shell on Enter, as its button does (#9117).
  "drop.end.enterNewShell": "Press Enter to start a new shell.",
  // Why a terminal's input is paused (#9117): the reason the menu's Paste
  // gives, and what the screen reader hears when a key was not sent.
  "input.paused.reconnecting": "The session is reconnecting",
  "input.paused.ended": "The session has ended",
  "input.paused.evicted": "Another window or computer controls this session",
  "input.notSent.reconnecting": "Not sent: “{tab}” is reconnecting.",
  "input.notSent.ended": "Not sent: “{tab}” has ended.",
  "input.notSent.evicted": "Not sent: another window or computer controls “{tab}”.",
  "input.tab": "the terminal",
  "drop.heading.server": "Server closed the connection — reconnecting…",
  "drop.heading.timeout": "Connection timed out — reconnecting…",
  "drop.autoReconnectOff":
    "Auto-reconnect is off for this connection. Turn it on with “Auto-reconnect” in the connection's settings.",
  "drop.autoReconnectOffTelnet":
    "Auto-reconnect is off for this connection: telnet connections start with it off. Turn it on with “Auto-reconnect” in the connection's settings.",
  // With a saved connection, the note is followed by a link that opens its
  // editor on the Auto-reconnect switch (#7545).
  "drop.autoReconnectOffShort": "Auto-reconnect is off for this connection.",
  "drop.autoReconnectOffTelnetShort":
    "Auto-reconnect is off for this connection: telnet connections start with it off.",
  "drop.turnOnAutoReconnect": "Turn on auto-reconnect…",
  "drop.retryNow": "Retry now",
  "drop.afterLastAttempt": "After attempt {max}, retrying stops and the tab offers Reconnect.",
  // Once the reconnect loop spent its budget (#9544), the resting screen says
  // so, so it reads differently from auto-reconnect off or a non-retryable drop.
  "drop.reconnectGaveUp": "termiHub tried {count} times and stopped.",
  "drop.reconnectGaveUpOnce": "termiHub tried once and stopped.",
  // Waiting for an unplugged serial device (#7111, #7454): the reason leads,
  // in two lines, with no agent-reattach wording (the agent link is fine).
  "drop.deviceWait.heading": "Waiting for {device}",
  "drop.deviceWait.missingLocal": "It is not present on this computer.",
  "drop.deviceWait.missingOnAgent": "It is not present on “{agent}”.",
  "drop.deviceWait.missingOnUnknownAgent": "It is not present on the remote agent.",
  "drop.deviceWait.reopens": "termiHub reopens it when you plug it back in",
  // ── Serial port scan prefixes (Settings ▸ Serial, #5712) ───────────────
  // The /dev prefix scan only runs on Linux; elsewhere the list is folded.
  "serialPrefixes.offLinux.note":
    "Prefix scanning only runs on Linux. This computer lists serial ports from the system.",
  // Where users looking for serial defaults should go instead (#5844).
  "serialPrefixes.offLinux.connectionSettings":
    "Baud rate, data bits, parity and flow control are set on each serial connection.",
  "serialPrefixes.offLinux.show": "Show Linux prefixes ({count})",
  "serialPrefixes.offLinux.hide": "Hide Linux prefixes",

  // ── Automation rows and run history (#5680, #5818) ──────────────────────
  // Sentence case; one empty-state wording for the run history.
  // The automation editor's still-needed line (#8080).
  "automation.missing.stepList": "at least one step",
  "automation.missing.step": "step {number} ({kind})",
  "automation.missing.steps": "the steps",
  "automation.missing.triggers": "the triggers",
  "automation.unsavedNote": "It cannot be saved yet. {missing}.",
  "automation.run.target": "Run in {target} ({keys})",
  "automation.run.noTarget": "Run… (no active terminal: choose where)",
  "automation.run.label": "Run {name}",
  "automation.run.labelPick": "Run {name} on…",
  "automation.stop.label": "Stop {name}",
  "automation.stop.allLabel": "Stop {name} on every terminal",
  "automation.stop.all": "Stop all ({count})",
  "automation.stop.target": "Stop on {target}",
  "automation.triggers.on": "Triggers on · {triggers}",
  "automation.triggers.off": "Triggers off · {triggers}",
  "automation.triggers.blocked": "Triggers are on but cannot start it · {triggers}",
  "automation.triggers.blockedHint":
    "It cannot run, so its triggers cannot start it now. You can still switch them.",
  "automation.triggers.switchHint":
    "Switches its triggers on or off. You can still run it yourself.",
  "automation.triggers.onState": "Triggers on",
  "automation.triggers.offState": "Triggers off",
  "automation.triggers.editorOn":
    "Lets the triggers below, hotkeys included, start it. You can always run it yourself; schedules have their own switch.",
  "automation.triggers.editorOff":
    "Nothing below starts it. You can still run it, and schedules have their own switch.",
  "automation.triggers.toggleOff": "Turn off the triggers of {name}",
  "automation.triggers.toggleOn": "Turn on the triggers of {name}",
  "automation.menu.triggersOff": "Turn triggers off",
  "automation.menu.triggersOn": "Turn triggers on",
  "automation.triggers.toggleFailed": "Couldn't change the triggers of “{name}”",
  "automation.importedInPart": "Imported in part: left out {parts}.",
  "automation.importedCheck": "Check it",
  "automation.missingCallee": "Step {step} runs an automation that is not in your library.",
  "automation.missingCalleeChoose": "Choose one",
  "automation.importedNote": "Imported in part, without {parts}. Check what it does, then save it.",
  "automation.blockedShort.unknown": "needs a newer termiHub",
  "automation.blockedShort.missingCallee": "runs a deleted automation",
  "automation.notice.missingSkipped":
    "Step {step} runs a deleted automation and will be skipped. The other steps run.",
  "automation.notice.missingMayStop":
    "Step {step} runs a deleted automation. The run stops there if it reaches that step.",
  "automation.noticeShort.missingSkipped": "step {step} will be skipped",
  "automation.noticeShort.missingMayStop": "step {step} may stop the run",
  "automation.blockedShort.local": "needs experimental features",
  "automation.blockedShort.localPrograms": "local programs are off in Security",
  "automation.replace.title": "Run “{name}”?",
  "automation.replace.message": "{running}. Running this stops that there; it is not resumed.",
  "automation.replace.one": "“{name}” is running in {where}, {progress}",
  "automation.replace.accept": "Stop it and run",
  "automation.triggerHint.hotkey": "When you press keys in a terminal",
  "automation.triggerHint.onConnect": "When a connection opens",
  "automation.triggerHint.onDisconnect": "When a connection closes",
  "automation.triggerHint.onOutputMatch": "When a terminal shows a text",
  "automation.triggerHint.schedule": "At a time, again and again",
  "automation.deletedConnection": "a deleted connection",
  "automation.program.refused": "You did not allow “{program}”. Nothing of it was started.",
  "automation.program.stops": "Don't allow: the step fails and the run stops.",
  "automation.program.goesOn": "Don't allow: the step fails and the run goes on.",
  "automation.startBlocked.waits": "step {step} waits for you",
  "automation.startBlocked.missing": "it asks for “{name}”, which has no default value",
  "automation.startBlocked.gone": "its connection was deleted",
  "automation.startBlocked.goneAll": "its connections were deleted",
  "automation.startBlocked.menu": "Cannot start this: {reason}",
  "automation.startBlocked.card": "Will not start it: {reason}.",
  "automation.startBlocked.one": "The trigger {trigger} will not work: {reason}.",
  "automation.startBlocked.row": "{trigger} will not start it: {reason}.",
  "automation.triggers.none": "No trigger can start it: {reason}.",
  "automation.triggers.noneState": "No trigger can start it",
  "automation.trigger.hotkey": "hotkey {keys}",
  "automation.trigger.onConnect": "connecting to {connections}",
  "automation.trigger.onDisconnect": "disconnecting from {connections}",
  "automation.trigger.onOutputMatch": "matching output in {connections}",
  "automation.schedule.next": "Next run {when}",
  "automation.schedule.nextOf": "Next run {when} ({count} schedules)",
  "automation.schedule.still": "Schedule still on: next run {when}",
  "automation.schedule.blocked": "Schedule blocked · {reason}",
  "automation.schedule.paused": "Schedules paused",
  "automation.schedule.on": "Schedule on",
  "automation.blocked.unknownStep":
    "Step {step} ({kind}) is from a newer termiHub. Update termiHub or delete the step.",
  "automation.blocked.unknownStepIn":
    "Step {step} runs “{name}”, which has a step ({kind}) from a newer termiHub. Update termiHub or delete the step.",
  "automation.blocked.missingCallee":
    "Step {step} runs an automation that was deleted, so the run would stop there. Choose another one in the step.",
  "automation.blocked.missingCalleeIn":
    "Step {step} runs “{name}”, which runs an automation that was deleted, so the run would stop there. Choose another one in that step.",
  "automation.blocked.localProcess":
    "It starts a program on this computer, which is experimental. Turn on {path}.",
  "automation.blocked.localPrograms": "It starts a program on this computer, and {path} is off.",
  "automation.blocked.turnOn": "Turn it on.",
  "automation.blocked.turnOnLabel": "Turn on {setting} in Settings ▸ Local programs",
  "automation.blocked.turnOnLabelGeneral": "Turn on {setting} in Settings ▸ General",
  "automation.blocked.label": "Blocked. Edit {name}",
  "automation.marker.waiting": "Waiting for you",
  "automation.running.step": "in {tab}, step {step} of {total}",
  "automation.running.typed": "in {tab}, {percent} % typed",
  "automation.running.waiting": "in {tab}, step {step} of {total} waits for you",
  "automation.running.show": "Show {tab}",
  "automation.finished.ranIn": "Ran “{name}” in {tab}",
  "automation.running.onTerminals": "On {count} terminals",
  "automation.marker.running": "Running",
  "automation.marker.runningCount": "Running {count}",
  "automation.marker.failed": "Failed",
  "automation.marker.triggersOff": "Off",
  "automation.marker.triggersOffHint": "They do not start it. You can still run it.",
  "automation.marker.failedLabel": "Last run failed. Show recent runs of {name}",
  // An automation row's reason line (#9304) and its steps.
  "automation.reason.failed": "Last run failed. {reason}",
  "automation.reason.failedBare": "Last run failed.",
  "automation.reason.openSettings": "Open settings",
  "automation.reason.runAgain": "Run again…",
  "automation.reason.history": "History",
  "automation.tooltip.lastRun": "Last run: {when}",
  "automation.tooltip.moreSteps": "{line} (+{count} more)",
  "automation.more.label": "More actions for {name}",
  "automation.empty.title": "No automations yet",
  "automation.list.title": "All automations",
  "automation.empty.description":
    "Record what you type in a terminal, or create one step by step. Run it with one click, on a trigger or on a schedule.",
  "runHistory.empty": "No runs yet.",

  // ── Automation history: one panel, unified origin labels (#5818) ────────
  "automationHistory.empty.filtered": "No runs of this automation yet.",
  "automationHistory.last": "Last: {outcome} · {time}",
  "automationHistory.empty.problems": "No runs failed or warned.",
  "automationHistory.empty.problemsFiltered": "No runs of this automation failed or warned.",
  "automationHistory.empty.stopped": "No runs were stopped.",
  "automationHistory.empty.stoppedFiltered": "No runs of this automation were stopped.",
  "automationHistory.counts.problems": "{count} failed or warned",
  "automationHistory.counts.problems.one": "1 failed or warned",
  "automationHistory.counts.stopped": "{count} stopped",
  "automationHistory.counts.stopped.one": "1 stopped",
  "automationHistory.only.problems": "Only runs that failed or warned.",
  "automationHistory.only.stopped": "Only stopped runs.",
  "automationHistory.lastFailed.one": "1 new failure",
  "automationHistory.lastFailed.many": "{count} new failures",
  "automationHistory.lastFailed.hint": "Failed since you last opened History",
  "automationHistory.outcome.tolerated.one": "Completed, 1 step failed",
  "automationHistory.outcome.tolerated.many": "Completed, {count} steps failed",
  // A History row's second line: its warning icon already says "Completed" (#9095).
  "automationHistory.outcome.toleratedShort.one": "1 step failed",
  "automationHistory.outcome.toleratedShort.many": "{count} steps failed",
  "automationHistory.origin.you": "You",
  // A schedule's Run now…: you started it, for that schedule (#9564).
  "automationHistory.origin.youFromSchedule": "You, from schedule “{name}”",
  "automationHistory.origin.hotkey": "Hotkey",
  "automationHistory.origin.trigger": "Trigger",
  "automationHistory.origin.schedule": "Schedule",
  "automationHistory.origin.scheduleNamed": "Schedule “{name}”",
  "automationHistory.schedule": "Schedule",
  "automationHistory.due": "Due",
  "automationHistory.reason": "Why",
  "automationHistory.origin.automation": "Another automation",
  "automationHistory.deleted": "The automation was deleted.",
  "automationHistory.next.continue":
    "Run it again and press Continue once you have typed what the terminal asks for.",
  "automationHistory.next.attended":
    "Run it yourself, or take the Wait for you step out to let it start by itself.",
  "automationHistory.next.reconnect": "Connect the terminal again, then run it again.",
  "automationHistory.next.reconnecting":
    "A reconnect is in progress. Run it again once the terminal is back.",
  "automationHistory.next.pattern":
    "Look in the terminal at what was printed. If it was only slow, run it again; otherwise correct the text or give the step more time.",
  "automationHistory.next.allow":
    "Allow the program under Settings ▸ Local programs, or run the automation yourself and allow it when asked.",
  "automationHistory.next.program":
    "The program itself failed. Run it by hand to see why, then run the automation again.",

  // ── Why a run failed, by its kind (#7158) ──────────────────────────────
  "runFailure.outputTimeout": "Waited {time} for “{pattern}”, but it never appeared.",
  "runFailure.outputTimeoutRegex":
    "Waited {time} for text matching “{pattern}”, but none appeared.",
  "runFailure.outputEnded": "Stopped waiting for “{pattern}” before it appeared.",
  "runFailure.outputEnded.next":
    "Run it again. If it stops again, look in the terminal at what was printed.",
  "runFailure.invalidPattern": "“{pattern}” is not a valid regular expression.",
  "runFailure.invalidPattern.next": "Correct the pattern in the Wait for output step.",
  "runFailure.disconnected": "The terminal stopped accepting input.",
  "runFailure.disconnectedTyped":
    "The terminal stopped accepting input after {typed} of {total} parts were typed.",
  "runFailure.waitTimedOut":
    "Nobody pressed Continue within {minutes} minutes, so nothing more was typed.",
  "runFailure.waitGone": "The terminal was closed or disconnected while the run waited for you.",
  "runFailure.programRefused": "“{program}” was not allowed to run.",
  "runFailure.programExit": "“{program}” ended with exit code {code}.",
  "runFailure.programExitUnknown": "“{program}” ended with an error.",
  "runFailure.programTimeout": "“{program}” ran too long and was stopped.",
  "runFailure.programTimeout.next":
    "Run it by hand to see why it takes so long, then run the automation again.",
  "runFailure.programError": "“{program}” could not be run: {detail}",
  "runFailure.programError.next":
    "Check that the program is on this computer, then run the automation again.",
  "runFailure.scriptUnconfirmed": "The script file “{path}” was not confirmed on this computer.",
  "runFailure.scriptUnconfirmed.next": "Confirm it, or choose it again, in the Run script step.",
  "runFailure.scriptUnreadable": "The script file “{path}” could not be read.",
  "runFailure.scriptUnreadable.next":
    "Check that the file is still there, or choose it again in the Run script step.",
  "runFailure.missingAutomation": "The automation this step runs was deleted.",
  "runFailure.missingAutomation.next": "Choose another one in the step.",
  "runFailure.automationCycle": "Automations call each other in a circle: {chain}.",
  "runFailure.automationCycle.next": "Take out one of the Run automation steps.",
  "runFailure.tooDeep": "Automations call each other more than {limit} levels deep.",
  "runFailure.tooDeep.next": "Call fewer automations from inside each other.",
  "runFailure.loopLimit": "A loop ran {limit} times and its condition still held.",
  "runFailure.loopLimit.next": "Check the loop's condition: it must stop holding at some point.",
  "runFailure.nestingLimit": "Conditions and loops are nested more than {limit} levels deep.",
  "runFailure.nestingLimit.next": "Put fewer steps inside each other.",
  "runFailure.unknownStep": "A step ({kind}) is from a newer termiHub.",
  "runFailure.unknownStep.next": "Update termiHub, or delete the step.",
  "runFailure.unsupported": "A {step} step cannot run here: this run has no terminal.",
  "runFailure.unsupported.next": "Take the step out, or run the automation in a terminal.",
  "runFailure.nested": "In “{automation}”, step {step}: {reason}",
  "runFailure.attempts": "It was tried {count} times.",
  "automationHistory.via.palette": "From the command palette",
  "automationHistory.via.onConnect": "When the connection opened",
  "automationHistory.via.onDisconnect": "When the connection closed",
  "automationHistory.via.onOutputMatch": "When the terminal output matched",
  "automationHistory.filter.all": "All automations",
  // How a run was started, after its time on every row, filtered or not (#6259, #6318).
  "automationHistory.tag.you": "by you",
  // A schedule's Run now…: by you, and the schedule it ran for (#9564).
  "automationHistory.tag.youFromSchedule": "by you, from schedule “{name}”",
  "automationHistory.tag.palette": "from palette",
  "automationHistory.tag.hotkey": "by hotkey",
  "automationHistory.tag.schedule": "by a schedule",
  "automationHistory.tag.scheduleNamed": "by schedule “{name}”",
  "automationHistory.tag.onConnect": "on connect",
  "automationHistory.tag.onDisconnect": "on disconnect",
  "automationHistory.tag.onOutputMatch": "on output match",
  "automationHistory.tag.automation": "by another automation",
  "automationHistory.tag.automationNamed": "by {name}",
  // The terminal a run typed into, on its row, so runs on two terminals read apart (#7246).
  "automationHistory.target.one": "on {name}",
  "automationHistory.target.many": "on {name} +{more}",
  "automationHistory.clear.filtered": "Clear runs…",
  "automationHistory.clear.all": "Clear history…",
  // One wording from the header action to the dialog's button, with the count (#6318).
  "automationHistory.clear.runOne": "1 run",
  "automationHistory.clear.runMany": "{count} runs",
  "automationHistory.clear.filteredAction": "Clear the {runs} of “{name}”…",
  "automationHistory.clear.filteredTitle": "Clear {runs} of “{name}”?",
  "automationHistory.clear.filteredMessage": "Other automations’ runs stay. This cannot be undone.",
  "automationHistory.clear.filteredConfirm": "Clear {runs}",
  "automationHistory.clear.allAction": "Clear all {runs}…",
  "automationHistory.clear.allTitle": "Clear all {runs}?",
  "automationHistory.clear.allMessage": "Every automation’s runs go. This cannot be undone.",
  "automationHistory.clear.allConfirm": "Clear all {runs}",
  // The mark of a line an automation typed into a terminal (#6021).
  "automation.mark.title":
    "Typed by the automation “{name}”, {how}, at {time}. Click to see its runs in History.",
  "automation.mark.how.manual": "when you ran it",
  "automation.mark.how.palette": "from the command palette",
  "automation.mark.how.hotkey": "by its hotkey",
  "automation.mark.how.onConnect": "when the connection opened",
  "automation.mark.how.onDisconnect": "when the connection closed",
  "automation.mark.how.onOutputMatch": "when the terminal output matched",
  "automation.mark.how.scheduled": "on its schedule",
  "automation.mark.how.byAutomation": "from another automation",

  // ── List rows: names on the row, settings in the tooltip (#5757) ────────
  "row.tooltip.tags": "Tags: {tags}",
  "macro.tooltip.types": "Types:",
  "macro.tooltip.lastRun": "Last run: {when} on {target}",
  "schedule.marker.lastFailed": "Last run failed",
  // Tunnels, services, workspaces, agents and recent sessions (#5770).
  "service.tooltip.traffic": "{active} now, {total} in all · sent {up} · received {down}",
  "service.tooltip.connection": "1 connection",
  "service.tooltip.connections": "{count} connections",
  "server.tooltip.root": "Serves {path}",
  "service.tooltip.runsOn": "Runs on {machine}",
  // The states of a service (#6028), tunnels and file servers alike.
  "service.state.stopped": "Stopped",
  "service.state.waiting": "Waiting",
  "service.state.starting": "Starting",
  "service.state.running": "Running",
  // It runs, but using it does not work (#8499): its target refuses, or its pair does not work here.
  "service.state.failing": "Failing",
  "service.state.reconnecting": "Reconnecting",
  "service.state.stopping": "Stopping",
  "service.state.error": "Error",
  // Its SSH connection was deleted: the same word as the row's mark and the list's count (#8430).
  "service.state.needsConnection": "Unlinked",
  // Its agent is not connected (or was removed): the same word as the row's mark (#8163).
  "service.state.notReachable": "Offline",
  // A waiting row under its offline agent's line (#6888): "Waiting for agent · until 14:32".
  "service.state.waitingForAgent": "Waiting for agent",
  // The one-word marks of a sidebar row (#8146); the full state is the mark's tooltip.
  // A tunnel whose SSH connection was deleted; its tooltip says why (#8430).
  "treeRow.mark.unlinked": "Unlinked",
  // It runs on an agent that is not connected: a service ("Offline") or a monitor
  // ("Agent offline"), the same word in both lists.
  "treeRow.mark.offline": "Offline",
  // A plugin the user switched off (#8147); its tooltip says "Off" too (#8163).
  "treeRow.mark.off": "Off",
  // Held back until something changes (#8200): a switch, a trust step, a deleted
  // step. One mark in every list (blockedMark); its tooltip starts with this word.
  "treeRow.mark.blocked": "Blocked",
  // A running service whose saved changes wait for a restart (#8228): the amber
  // warning mark; its tooltip starts with this word ("Restart to apply your changes.").
  "treeRow.mark.restart": "Restart",
  // A stop that waits for its agent to come back (#8414): nothing happens until it does.
  "service.mark.pending": "Pending",
  // A stopped service that starts by itself (#8414); its tooltip says when.
  "service.mark.auto": "Auto",
  // A folder shared for now (#8791), in every state; its tooltip says it is removed
  // when termiHub closes.
  "service.mark.temporary": "Temporary",
  // A service tab's state while it runs but does not work (#8414): the tab draws
  // the warning mark and says it in its name.
  "service.tab.targetRefused": "Running, but what it reaches refuses connections",
  "service.tab.notHere": "Running, but it does not work on this computer",
  "service.reason.waitingUntil": "until {time}",
  // What a file server is for (#6028, #6036), in the same words everywhere.
  "share.type.label": "What it is for",
  "share.type.http.label": "Web server",
  "share.type.http.summary": "Open a folder in a browser",
  "share.type.http.fact": "Anyone with a browser; nothing to install",
  "share.type.http.lead": "Share a folder that others open in a web browser.",
  "share.type.http.how":
    "Runs a web server on {machine}. Others can list and download files, not upload. A sign-in is optional.",
  "share.type.http.example": "Example: hand a build to a colleague on the same network.",
  "share.type.ftp.label": "FTP server",
  "share.type.ftp.summary": "Upload and download files",
  "share.type.ftp.fact": "Needs an FTP program; others can upload if you allow it",
  "share.type.ftp.lead": "Share a folder with programs and devices that speak FTP.",
  "share.type.ftp.how":
    "Runs an FTP server on {machine}. Others get files, and put files unless it is only for download. They sign in, or not when you allow it.",
  "share.type.ftp.example": "Example: a scanner or a camera that stores its files by FTP.",
  "share.type.tftp.label": "TFTP server",
  "share.type.tftp.summary": "Give files to a device",
  "share.type.tftp.fact": "For switches, routers, phones; no password",
  "share.type.tftp.lead": "Give files to devices that only speak TFTP.",
  "share.type.tftp.how":
    "Runs a TFTP server on {machine}. There is no sign-in: whoever reaches it gets files, and puts files unless it is only for download.",
  "share.type.tftp.example": "Example: firmware or network boot for a router or a phone.",
  // What a service row says and offers (#6028).
  "service.what.local": "Reach {target} through {server}",
  // Leads with the port, the part that tells two tunnels to one server apart (#6342).
  "service.what.local.server": "Reach port {port} on {server}",
  "service.what.local.serverNoPort": "Reach something on {server}",
  "service.what.remote": "Let {server} reach this computer",
  "service.what.remote.target": "Let {server} reach {target}",
  "service.what.remote.there": "Let {server} reach that machine",
  "service.what.dynamic": "Browse through {server} (SOCKS5)",
  "service.what.unknownServer": "the SSH server",
  "service.what.http": "Open a folder in a browser",
  "service.what.ftp.readOnly": "Download only",
  "service.what.ftp.write": "Download and upload",
  "service.what.tftp.readOnly": "Give files to a device",
  "service.what.tftp.write": "Give and receive files",
  "service.risk.upload.here": "Anyone on your network can upload",
  "service.risk.upload.there": "Anyone who reaches that machine can upload",
  // Who reaches a running service, beside its address (#6063).
  "service.reach.here": "only this computer",
  "service.reach.noDevice": "Only this computer, no device can reach it.",
  "service.reach.noDeviceThere": "Only that machine, no device can reach it.",
  "service.reach.network": "anyone on your network",
  "service.reach.network.password": "anyone on your network with the password",
  "service.reach.networkUnknown":
    "Open to your network. This computer has no network address now; it appears here once you are connected. Port {port}.",
  "service.reach.anyoneThere": "anyone who reaches that machine",
  "service.reach.anyoneThere.password": "anyone who reaches that machine, with the password",
  "service.reach.thereUnknown":
    "Open to that machine's network. Its address is not known. Port {port}.",
  "service.reach.onlyOn": "only on {machine}",
  "service.reach.anyoneOn.ifAllowed": "anyone who reaches {machine}, if its SSH server allows it",
  "service.reach.anyoneOn": "anyone who reaches {machine}",
  "service.reach.onUnknown": "Open to {machine}'s network. Its address is not known. Port {port}.",
  // The part of a chained tunnel that runs on this computer.
  "service.chain.hopName": "On this computer",
  "service.chain.hopFullName": "{parent} (hop on this computer)",
  "service.chain.hopWhat": "Brings it to this computer",
  "service.chain.notHere": "Does not work on this computer, see below.",
  // How many of a list run.
  "service.counts.running": "{running} of {total} running",
  "service.counts.error": "{count} errors",
  "service.counts.error.one": "1 error",
  // Running, but it does not work (#8499).
  "service.counts.failing": "{count} failing",
  // The word its rows show (#8430).
  "service.counts.needsConnection": "{count} unlinked",
  "service.counts.notKnown": "{count} offline",
  "service.counts.reconnecting": "{count} reconnecting",
  "service.counts.waiting": "{count} waiting",
  "service.counts.label": "Show only",
  "service.only.running": "Only running services.",
  "service.only.error": "Only errors.",
  "service.only.failing": "Only what runs but fails.",
  // Every errored one is unlinked: the word its count and rows show (#8430).
  "service.only.needsConnection": "Only what is unlinked.",
  "service.only.notKnown": "Only what is offline.",
  "service.only.reconnecting": "Only what reconnects.",
  "service.only.waiting": "Only what waits.",
  "service.only.all": "Show all",
  "service.where.here": "this computer",
  "service.where.agent": "agent {agent}",
  "service.where.agentRemoved": "a removed agent",
  "service.where.agentUnknown": "an agent",
  "service.where.unknown": "an unknown machine",
  "service.addressCopied": "Copied the address",
  "service.addressCopied.onlyOn": "Copied. Works only on {machine}",
  "service.more": "More",
  "service.menu": "Service actions",
  "service.moreActions": "More actions for {name}",
  "service.next.chooseConnection": "Choose connection",
  "service.next.usePort": "Use {port}",
  // Each remedy that opens the editor names what it changes (#8415): never a bare
  // "Edit" beside the menu's "Edit…".
  "service.next.changePort": "Change the port",
  "service.next.editTarget": "Edit what to reach",
  "service.next.editSettings": "Edit settings",
  "service.next.connectAgent": "Connect agent",
  "service.next.connectAndStart": "Connect and start",
  "monitor.next.setUpAgain": "Set it up again",
  "monitor.next.edit": "Edit…",
  "monitor.action.startNamed": "Start {name}",
  "monitor.failure.unexpected": "HTTP {status}, expected {expected}",
  "monitor.state.up": "Up",
  "monitor.alert.down": "{name} is down: {detail}",
  "monitor.alert.recovered": "{name} is up again: {detail}",
  "monitor.alert.noResponse": "no response",
  "monitor.alert.open": "Show monitor",
  "monitor.alert.badge.one": "{count} monitor down",
  "monitor.alert.badge.other": "{count} monitors down",
  "hostAlert.disk": "{host}: disk {value}% full",
  "hostAlert.memory": "{host}: memory {value}% used",
  "hostAlert.swap": "{host}: swap {value}% used",
  "hostAlert.offline": "{host}: host monitoring is offline",
  "hostAlert.recovered": "{host} is back to normal",
  "hostAlert.show": "Show",
  "hostAlert.chip.one": "{count} host needs a look",
  "hostAlert.chip.other": "{count} hosts need a look",
  "monitor.state.checking": "Checking",
  // Its agent is not connected: the word its row mark shows (#8163).
  "monitor.state.agentOffline": "Offline",
  "monitor.state.notStarted": "Not started",
  "monitor.state.lastCheckFailed": "Stopped, last check failed",
  "monitor.where.here": "This computer",
  "monitor.where.unknown": "Location unknown",
  "monitor.repair.title": "Set up {name} again",
  "monitor.repair.chooseWhere": "Choose where it runs",
  "monitor.repair.choose": "Choose…",
  "monitor.repair.saveAndStart": "Save and start",
  "monitor.form.title": "New monitor",
  "monitor.form.saveAndStart": "Save and start",
  // One heading per failed action (#8434), never one vague "could not be changed".
  "monitor.failed.create": "The new monitor could not be saved",
  "monitor.failed.save": "The changes could not be saved",
  "monitor.failed.start": "The monitor could not be started",
  "monitor.failed.stop": "The monitor could not be stopped",
  "monitor.failed.pause": "The monitor could not be paused",
  "monitor.failed.resume": "The monitor could not be resumed",
  // One plain sentence per known failure kind; the raw text is behind Details.
  "monitor.failed.dns": "The host name in the URL was not found. Check its spelling.",
  "monitor.failed.timeout": "The host did not answer in time. Check that it is up, then try again.",
  "monitor.failed.unreachable":
    "The host could not be reached. Check the network connection, then try again.",
  "monitor.failed.permission":
    "The machine the monitor runs on did not allow it. Check that user's rights, then try again.",
  "monitor.failed.retry": "Retry",
  "monitor.failed.editUrl": "Edit URL",
  "monitor.failed.details": "Details",
  "monitor.form.saved": "Saved and started “{name}”.",
  "monitor.form.repairKeeps": "{name} keeps its recorded checks.",
  "monitor.checks.title": "Checks of {name}",
  "monitor.checks.heading": "Checks",
  "monitor.checks.headingName": " of {name}",
  "monitor.form.editTitle": "Edit {name}",
  "monitor.form.save": "Save",
  "monitor.form.saveAndRestart": "Save and restart",
  "monitor.form.savedChanges": "Saved “{name}”.",
  "monitor.form.savedNotStarted": "Saved “{name}”, but not started.",
  "monitor.form.savedStarted": "Saved and started “{name}”.",
  "monitor.form.savedRestarted": "Saved and restarted “{name}”.",
  "monitor.form.savedNowStopped": "Saved “{name}”. It has stopped since.",
  "monitor.action.edit": "Edit",
  "monitor.action.open": "Open",
  "monitor.deleted": "Deleted monitor “{name}”.",
  "monitor.deleted.checks.one": "Deleted monitor “{name}” and its {count} recorded check.",
  "monitor.deleted.checks.other": "Deleted monitor “{name}” and its {count} recorded checks.",
  "monitor.delete.details": "Its recorded checks are deleted with it.",
  "monitor.delete.details.many": "Their recorded checks are deleted with them.",
  "monitor.deleted.many": "Deleted {count} monitors and their recorded checks.",
  "monitor.folder.count.one": "1 monitor",
  "monitor.folder.count.other": "{count} monitors",
  "monitor.folder.new": "New monitor",
  "monitor.folder.moveFailed": "Couldn't put the new monitor into its folder",
  "monitor.newFolder": "New folder",
  "monitor.more": "More network tools actions",
  "monitor.menu": "Monitor {name}",
  "service.next.keepRunning": "Keep running",
  "service.next.letReach": "Let devices reach it",
  "service.next.letOthersReach": "Let others reach it",
  "service.next.checkAgain": "Check again",
  "service.next.chooseMachine": "Choose machine",
  "service.next.unlock": "Unlock",
  "service.next.editConnection": "Edit connection",
  "service.next.retryNow": "Retry now",
  "service.next.openTerminal": "Open a terminal on {via}",
  "service.next.reviewKey": "Review key",
  "tunnel.diagram.fails": "Fails here",
  "service.next.chooseFolder": "Choose folder",
  // Its address is gone from this computer (#10149).
  "service.next.chooseWho": "Choose who can open it",
  // Saved changes of a running service wait for a restart (#6774).
  "service.next.restart": "Restart",
  "service.reason.restartToApply": "Restart to apply your changes.",
  "service.reason.targetRefused": "{target} refused the connection. Last: {last}, {times}.",
  "service.reason.siteRefused": "A site refused the connection. Last: {last}, {times}.",
  "service.refused.once": "once",
  "service.refused.times": "{count} times",
  "service.reason.portHeld": "Port {port} is used by “{name}”.",
  // As the backend says it of an offline agent (#6778).
  "service.reason.agentOffline":
    "Its agent is not connected. It may still run there; termiHub cannot tell.",
  "service.reason.agentRemoved": "Its agent was removed from termiHub. It may still run there.",
  "service.reason.needsConnection": "Its SSH connection was deleted.",
  "service.action.start": "Start",
  "service.action.stop": "Stop",
  // Stop on a row whose agent is offline queues the stop (#6888).
  "service.action.stop.whenAgentBack": "Stops it when the agent connects",
  // The same stop, in words on the state line (services-1, #7524).
  "service.action.stop.whenBack": "Stop when back",
  "service.action.cancel": "Cancel",
  "service.action.stopWaiting": "Don't start",
  "service.action.retry": "Retry",
  // Its accessible name in Open connections, where rows of many services meet (#7874).
  "service.action.retry.named": "Retry {name}",
  "service.action.copyAddress": "Copy address",
  // A running service's second hover action (#8416): what it copies, and who reaches it.
  "service.action.copyAddress.tip": "Copy {address}",
  "service.action.copyAddress.onlyOn": "Copy address (works only on {machine})",
  "service.action.openInBrowser": "Open in browser",
  "service.action.activity": "Activity",
  "service.action.edit": "Edit",
  "service.action.restart": "Restart",
  "service.action.duplicate": "Duplicate",
  "service.action.delete": "Delete",
  "service.rename.failed": "Couldn't rename the service",
  // Where a service runs (#6028): a stored host this build does not know.
  "service.host.unreadable": "termiHub cannot read where it runs",
  "service.host.moveHint":
    "It is running. Saving stops it; start it again to run it on the machine you chose.",
  // Stop, restart and delete, for both kinds (#6068).
  "service.confirm.stop.title": "Stop “{name}”?",
  "service.confirm.restart.title": "Restart “{name}”?",
  // Stop all says how many stop and lists who it cuts off (#7875).
  "service.confirm.stopAll.title": "Stop {count} running services?",
  "service.confirm.stopAll.titleMixed": "Stop {count} services?",
  "service.confirm.stopAll.inUse.one": "1 is in use. Stopping cuts off who is connected:",
  "service.confirm.stopAll.inUse": "{count} are in use. Stopping cuts off everyone connected:",
  "service.confirm.stopAll.idle": "Nobody is connected to them now.",
  "service.confirm.stopAll.more": "and {count} more",
  // A multi-selection's Restart N asks as Stop all does (#9818).
  "service.confirm.restartAll.title": "Restart {count} running services?",
  "service.confirm.restartAll.inUse.one":
    "1 is in use. Restarting cuts off who is connected; they can connect again:",
  "service.confirm.restartAll.inUse":
    "{count} are in use. Restarting cuts off everyone connected; they can connect again:",
  // The run items of a multi-selection's row menu (#9818), worded as Connect N.
  "service.bulk.start": "Start {count}",
  "service.bulk.stop": "Stop {count}",
  "service.bulk.pause": "Pause {count}",
  "service.bulk.restart": "Restart {count}",
  "service.bulk.withRest": "{action} ({rest})",
  "service.bulk.alreadyRunning.one": "1 is already running",
  "service.bulk.alreadyRunning": "{count} are already running",
  "service.bulk.alreadyStopped.one": "1 is already stopped",
  "service.bulk.alreadyStopped": "{count} are already stopped",
  "service.bulk.notRunning.one": "1 is not running",
  "service.bulk.notRunning": "{count} are not running",
  "service.bulk.noneStopped": "All of them already run",
  "service.bulk.noneRunning": "None of them runs",
  // An item that acts on none names no count (#9969): "Start", never "Start 0".
  "service.bulk.start.none": "Start",
  "service.bulk.stop.none": "Stop",
  "service.bulk.pause.none": "Pause",
  "service.bulk.restart.none": "Restart",
  // Why a row of the selection is left out, other than being in that state (#9969).
  "service.bulk.causes": "{first}, {rest}",
  "service.bulk.setUpAgain.one": "1 needs setting up again",
  "service.bulk.setUpAgain": "{count} need setting up again",
  "service.bulk.setUpAgain.all": "All of them need setting up again",
  "service.bulk.chooseConnection.one": "1 needs an SSH connection chosen",
  "service.bulk.chooseConnection": "{count} need an SSH connection chosen",
  "service.bulk.chooseConnection.all": "All of them need an SSH connection chosen",
  // Rows left out because their agent is not connected (#10225): the agent by
  // name when they all wait for one, else theirs.
  "service.bulk.agentOffline.one": "1 waits for {agent} to connect",
  "service.bulk.agentOffline": "{count} wait for {agent} to connect",
  "service.bulk.agentOffline.all": "All of them wait for {agent} to connect",
  "service.bulk.agentsOffline.one": "1 waits for its agent to connect",
  "service.bulk.agentsOffline": "{count} wait for their agents to connect",
  "service.bulk.agentsOffline.all": "All of them wait for their agents to connect",
  "service.bulk.stopping.one": "1 is stopping",
  "service.bulk.stopping": "{count} are stopping",
  "service.bulk.stopping.all": "All of them are stopping",
  "service.bulk.paused.one": "1 is already paused",
  "service.bulk.paused": "{count} are already paused",
  "service.bulk.paused.all": "All of them are already paused",
  "service.restartMany.failed": "Couldn't restart every service",
  "service.stopAll": "Stop all services",
  "service.openConnections": "Open connections",
  "service.stopAll.failed": "Not every service could be stopped",
  // Who a stop cuts off (#6117): "connected", never "connections", which
  // names the saved SSH connections everywhere else.
  "service.confirm.inUse.stop.one": "Someone is connected to it now. Stopping cuts them off.",
  "service.confirm.inUse.stop": "{count} are connected to it now. Stopping cuts them all off.",
  "service.confirm.inUse.restart.one":
    "Someone is connected to it now. Restarting cuts them off; they can connect again.",
  "service.confirm.inUse.restart":
    "{count} are connected to it now. Restarting cuts them all off; they can connect again.",
  "service.delete.running": "It is running. Deleting stops it.",
  "service.delete.running.one":
    "It is running and someone is connected. Deleting stops it and cuts them off.",
  "service.delete.running.more":
    "It is running and {count} are connected. Deleting stops it and cuts them all off.",
  "service.delete.idle": "It is not running.",
  "service.delete.notReachable":
    "It may still run on its agent, which is not connected. It will be stopped when the agent is back.",
  "service.delete.hop":
    "It is the part of a chained tunnel on this computer. Without it localhost no longer reaches the port; the part on the agent stays.",
  "service.delete.parent": "Its part on this computer, “{name}”, is deleted, too.",
  "service.delete.folder": "The folder and its files stay.",
  "service.delete.many.running.one": "{name} is running. Deleting stops it.",
  "service.delete.many.running": "{names} are running. Deleting stops them.",
  // The Services sidebar (#6028).
  "service.palette.show": "Show services",
  "service.palette.start": "Start service: {name}",
  "service.palette.stop": "Stop service: {name}",
  "service.palette.stop.open": "Stop service: {name} ({count} connected)",
  // A service's other palette entries, the actions of its row's menu (#8419).
  "service.palette.retry": "Retry service: {name}",
  "service.palette.copyAddress": "Copy service address: {name}",
  "service.palette.activity": "Show service activity: {name}",
  "service.palette.edit": "Edit service: {name}",
  // Its row's run control (#8500): the step that clears its reason, named as
  // the row's button ("Use 8081: Docs"), and Restart while saved changes wait.
  "service.palette.step": "{step}: {name}",
  "service.palette.restart": "Restart service: {name}",
  // A hop, which its row shows under its parent, named after that parent (#8500).
  // A service's row leads with its name, its action at the end (#8737):
  // "Shop · Start · Service". The phrases above stay what a search finds.
  "service.palette.kind": "Service",
  "service.palette.does.start": "Start",
  "service.palette.does.stop": "Stop",
  "service.palette.does.stop.open": "Stop · {count} connected",
  "service.palette.does.retry": "Retry",
  "service.palette.does.restart": "Restart",
  "service.palette.does.copyAddress": "Copy address",
  "service.palette.does.activity": "Show activity",
  "service.palette.does.edit": "Edit",
  // Alt+Enter on a service's row lists its other actions (#10108).
  "service.palette.moreActions": "{key}: more actions",
  // ── The one sidebar search and no-results state (#7904) ──────────────
  "sidebar.search.placeholder": "Search {things}",
  "sidebar.search.clear": "Clear search",
  // Two parts, so the query keeps its quotes on one line and is cut in its
  // middle when it does not fit (#8175): "No {things} match" + "“{query}”.".
  "sidebar.noResults": "No {things} match",
  "sidebar.noResults.query": "“{query}”.",
  // The hint under a search that found nothing (#9223): the same words in
  // Settings and the command palette.
  "search.noResults.hint": "Try fewer or other words.",
  // The hint under a search that names a host it has not saved (#10100).
  "search.noResults.hostHint": "Not saved yet. Connect once, or save it.",
  // The one search count (#6840, #8578): beside a list's search, and in a
  // find bar's count slot at zero. A find bar that steps through its matches
  // says where it is the way the editor's find does: "2 of 7".
  "search.count.none": "No matches",
  "search.count.one": "1 match",
  "search.count": "{count} matches",
  "search.position": "{index} of {count}",
  // A find bar whose count stopped at its cap says so (#9457): "2 of 5,000+".
  "search.count.atLeast": "{count}+ matches",
  "search.position.atLeast": "{index} of {count}+",
  // A Connections search that reads as a host it has not saved (#8467): the
  // no-results block offers the quick connect and a prefilled new connection.
  "sidebar.noResults.connectTo": "Connect to {target}",
  "sidebar.noResults.saveAsNew": "Save as new connection…",
  // The connect entries of a row menu (#8201); on a multi-selection they name
  // the count, as every other bulk entry does (#8464).
  "connect.menu.connect": "Connect",
  "connect.menu.newPanel": "Connect in new panel",
  "connect.menu.connectMany": "Connect {count}",
  "connect.menu.newPanelMany": "Connect {count} in new panel",
  // A toolbar's New that opens a menu of kinds reads "New ▾" (#8144).
  "sidebar.toolbar.new": "New",
  "service.palette.new": "New service: {what} · {technical}",
  "service.new": "New service",
  "service.actions": "Service actions",
  "service.list": "Services",
  "service.unnamed": "this service",
  "service.group.tunnels": "SSH tunnels",
  "service.group.fileServers": "File servers",
  // Each group's folders (#9278): the New menu's entries and a closed folder's count.
  "service.new.group.folder": "New folder",
  "service.new.folder.tunnel": "Folder for SSH tunnels",
  "service.new.folder.fileServer": "Folder for file servers",
  // A folder's menu makes a service inside it (#9823).
  "service.folder.new.tunnel": "New tunnel",
  "service.folder.new.fileServer": "New file server",
  "service.folder.count.tunnel.one": "1 tunnel",
  "service.folder.count.tunnel.other": "{count} tunnels",
  "service.folder.count.fileServer.one": "1 file server",
  "service.folder.count.fileServer.other": "{count} file servers",
  // The line of an offline agent: a group header like the others, its name, its
  // state and how many services it has, and one short line under it (#6888).
  "service.agent.offline": "Offline",
  "service.agent.count.one": "1 service",
  "service.agent.count": "{count} services",
  "service.agent.note.unknown":
    "Services on this agent may still be running; termiHub cannot check until it connects.",
  "service.agent.note.waiting": "Its services start when it connects.",
  // In one reading (#6117).
  "service.agent.note.stopping": "Its services stop when it connects.",
  // The tooltip of the line: which ones, by kind (#6888).
  "service.agent.tip.waiting": "Start when it connects: {services}",
  "service.agent.tip.unknown": "May still run there: {services}",
  "service.agent.tip.stopping": "Stop when it connects: {services}",
  "service.agent.keepAll": "Keep all running",
  "service.agent.keepFailed": "Couldn't keep them running",
  "service.agent.tunnel": "1 tunnel",
  "service.agent.tunnels": "{count} tunnels",
  "service.agent.server": "1 file server",
  "service.agent.servers": "{count} file servers",
  "service.agent.both": "{tunnels} and {servers}",
  "service.empty.title": "No services yet",
  "service.empty.text":
    "A service lets you use something through an SSH server, or gives a folder to others.",
  "service.empty.noConnection": "Connecting through SSH needs a saved SSH connection.",
  "service.empty.newConnection": "New connection",
  "service.new.group.ssh": "Connect through SSH",
  "service.new.local": "Reach something through a server",
  "service.new.local.technical": "SSH tunnel, local (ssh -L)",
  "service.new.local.example": "Such as a database.",
  "service.new.remote": "Let a server reach something here",
  "service.new.remote.technical": "SSH tunnel, remote (ssh -R)",
  "service.new.remote.example": "Such as a web app.",
  "service.new.dynamic": "Browse through a server",
  "service.new.dynamic.technical": "SOCKS5 proxy, dynamic (ssh -D)",
  "service.new.dynamic.example": "As if you were there.",
  "service.new.group.share": "Share a folder",
  "service.new.http": "Open it in a browser",
  "service.new.http.technical": "Web server (HTTP)",
  "service.new.ftp": "Upload and download files",
  "service.new.ftp.technical": "FTP server",
  "service.new.tftp": "Give files to a device",
  "service.new.tftp.technical": "TFTP server, firmware and network boot",
  // The tunnels of an SSH connection, in its editor (#6028, slice 13).
  "connection.tunnels.hint":
    "The tunnels through this connection. They are the same as in Services; changes apply at once.",
  "connection.tunnels.showServices": "Show in Services",
  "connection.tunnels.none": "No tunnels through this connection yet",
  "connection.tunnels.noneHint": "Use New tunnel to forward a port through this connection.",
  "connection.tunnels.new": "New tunnel",
  "connection.tunnels.unsaved": "Tunnels go through a saved connection and are saved on their own.",
  "connection.tunnels.saveAndAdd": "Save and add tunnel",
  "connection.tunnels.followsParent": "Follows its chained parent",
  "connection.tunnels.startWithShort": "Start when a session opens",
  "connection.tunnels.startWith": "Start {name} when a session to this connection opens",
  // The Activity of a service, both kinds (#6028, slice 9).
  "service.activity.label": "Activity of {name}",
  "service.activity.since": "Since {time}",
  "service.activity.now": "Connected now",
  "service.activity.total": "Connections in all",
  "service.activity.sent": "Sent",
  "service.activity.received": "Received",
  "service.activity.reach": "Who reaches it: {reach}.",
  "service.activity.reachOn": "It opens on {machine}. Who reaches it: {reach}.",
  "service.activity.events": "What happened",
  "service.activity.events.none": "Nothing happened to it since termiHub started.",
  // One sentence for every service, naming what 200 counts (#6259).
  "service.activity.events.note":
    "The last 200 events this computer saw since termiHub started, not saved to disk.",
  "service.activity.events.agent": "The agent may know more.",
  // "What happened" copies as the request log does (#10151).
  "service.activity.events.copy.label": "Copy what happened",
  "service.activity.events.copied": "Copied what happened",
  "service.activity.copy.tunnel": "SSH tunnel",
  "service.activity.copy.fileServer": "File server",
  "service.activity.requests": "Requests",
  "service.activity.use.local":
    "Point your program at this address instead of the target. termiHub carries it through the SSH server.",
  "service.activity.use.remote":
    "Programs on the server use this address and reach what you chose here.",
  "service.activity.use.dynamic":
    "Set this address as the SOCKS5 proxy of your browser or program.",
  "service.activity.use.http":
    "Open this address in a browser, here or on a device that reaches it.",
  // The how-to follows where it can be reached (#6117).
  "service.activity.use.http.here": "Open it in a browser on this computer.",
  "service.activity.use.http.network": "Open it in a browser on any device on your network.",
  "service.activity.use.http.there":
    "It works only on {machine}: open it in a browser there, not here.",
  "service.activity.use.ftp.here": "Connect an FTP program on this computer to this address.",
  "service.activity.use.ftp.network":
    "Connect an FTP program on any device on your network to this address.",
  "service.activity.use.ftp.there":
    "It works only on {machine}: connect an FTP program there, not here.",
  "service.activity.use.local.there":
    "It works only on {machine}: programs there use this address instead of the target, not programs here.",
  "service.activity.use.dynamic.there":
    "It works only on {machine}: set it as the SOCKS5 proxy of a browser or program there, not here.",
  "service.activity.use.ftp": "Connect an FTP program to this address.",
  "service.activity.use.tftp": "Point the TFTP client of the device at this address.",
  "service.editor.settings": "Settings",
  "service.editor.views": "Settings or activity",
  // A file server's Activity panel (#6063).
  "server.activity.nobody": "Nobody has connected yet.",
  "server.activity.nobody.hint": "Requests and connected devices appear here.",
  "server.activity.now": "Now",
  "server.activity.transfer": "{client} · {amount} so far",
  "server.activity.someone": "Unknown device",
  "server.activity.copy": "Copy",
  "server.activity.copy.label": "Copy requests",
  "server.activity.clear": "Clear",
  "server.activity.clear.label": "Clear requests",
  "server.activity.cleared": "Requests cleared",
  "server.activity.clear.failed": "Couldn't clear the requests",
  "server.activity.clear.already": "The requests were already cleared.",
  "server.activity.failed": "Failed",
  "server.activity.unavailable": "Activity is not available.",
  "server.activity.noAnswer": "The server runs. Its activity could not be read.",
  "server.activity.oldAgent": "Update agent {agent} to see who uses the server.",
  "server.activity.notYet": "Nothing yet.",
  "server.activity.appearsWhenRun":
    "Requests and connected devices appear here once the server runs.",
  "server.editor.copyHint":
    "A copy does not get the password. Enter it here, or the copy cannot start.",
  "server.editor.runOn": "Run on",
  "server.editor.address.offline":
    "{agent} is not connected, so termiHub cannot list its addresses. Type one, or connect it.",
  "server.editor.address.old":
    "Update agent {agent} to choose from its addresses. Type one meanwhile.",
  "server.editor.address.failed": "{agent} did not say its addresses. Type one.",
  // The file server dialog (#6063).
  "service.editor.new": "New service · {technical}",
  "service.editor.changeType": "Change what it is for",
  "service.editor.afterRestart": "Changes apply when it restarts.",
  // Beside Save of a running service whose editor holds no change (#7873).
  "service.editor.noChanges": "No changes yet.",
  "service.editor.portTaken": "Port {port} is used by “{name}”.",
  // A port below 1024 on Linux: a warning, never a refusal (#10149).
  "service.editor.portPrivileged":
    "On Linux, only an administrator may open a port below 1024: start termiHub so, or allow it (CAP_NET_BIND_SERVICE).",
  "service.editor.portTakenShort": "Port {port} is taken",
  "service.editor.save": "Save",
  // While it runs, Save keeps it running as it is (#6117).
  "service.editor.saveLater": "Save, apply later",
  "service.editor.unsavedRunning": "It keeps running unchanged.",
  // The start mode beside Save, so one saved at once is not a surprise (#6221).
  "service.editor.startsWithTermiHub": "Starts when termiHub starts.",
  "service.editor.startsWithSession": "Starts when a session to {server} opens.",
  "service.editor.startsWithBoth": "Starts when termiHub starts or a session to {server} opens.",
  "service.editor.startsByHand": "Starts only when you start it.",
  // How a service starts, on its row (#6776).
  "service.start.byHand": "Starts only when you start it.",
  "service.start.termiHub": "Starts when termiHub starts.",
  "service.start.session": "Starts with sessions to {server}; keeps running after they close.",
  "service.start.both":
    "Starts when termiHub starts and with sessions to {server}; keeps running after they close.",
  "service.start.suffix.termiHub": "starts with termiHub",
  "service.start.suffix.session": "starts with sessions to {server}",
  "service.start.suffix.both": "starts with termiHub or sessions to {server}",
  "tunnel.editor.startWithConnection.hint": "It keeps running after the session closes.",
  "service.editor.running": "{technical} · Running",
  // Only while saved changes wait (#6774).
  "service.editor.runningPending": "{technical} · Running. Restart to apply your changes.",

  "service.editor.saveAndStart": "Save and start",
  "service.editor.saveAndRestart": "Save and restart",
  "server.editor.folder": "Folder to share",
  "server.editor.folder.there": "A folder on that machine, as a full path.",
  "server.editor.folder.choose": "Choose…",
  "server.editor.name.placeholder": "The folder's name",
  "server.editor.who": "Who can open it",
  "server.editor.listing": "Show the list of files",
  "server.editor.askPassword": "Ask for a password",
  "server.editor.who.here": "Only this computer",
  "server.editor.who.network": "Anyone on your network",
  "server.editor.who.there": "Only that machine",
  "server.editor.who.anyoneThere": "Anyone who reaches that machine",
  "server.editor.missing": "Still needed: {fields}",
  "server.editor.fix": "Fix: {fields}",
  "server.editor.notSaved": "Not saved. ",
  "server.editor.copyName": "Copy of {name}",
  "server.editor.saveFailed": "Failed to save the file server",
  "server.editor.port": "Port",
  "server.editor.tftp.other":
    "Devices usually ask on port 69. Set the device to port {port}, or use 69 here.",
  "server.editor.tftp.69.free": "Devices ask on this port by default.",
  "server.editor.tftp.69.agent":
    "Devices ask on this port by default. On Linux, the agent may open it only as an administrator or with CAP_NET_BIND_SERVICE.",
  "server.editor.who.devices": "Devices and anyone else on your network",
  "server.editor.who.one.here": "Anyone who reaches one address of this computer",
  "server.editor.who.one.there": "Anyone who reaches one address of that machine",
  "server.editor.who.address": "Address",
  "server.editor.who.address.placeholder": "e.g. 10.0.0.5",
  "server.editor.address": "Address:",
  "server.editor.can": "What they can do",
  "server.editor.can.download": "Download only",
  "server.editor.can.upload": "Download and upload",
  "server.editor.username": "User name",
  "server.editor.password": "Password",
  "server.editor.password.saved": "Saved, leave blank to keep",
  "server.editor.name": "Name",
  "server.editor.description": "Description (optional)",
  "server.editor.description.placeholder": "One short line for the sidebar",
  "server.editor.autoStart": "Start when termiHub starts",
  "server.editor.temporary": "Remove when termiHub closes",
  "server.editor.share.title": "Share {name} for now",
  "server.temporary": "Removed when termiHub closes",
  "server.editor.error.folder": "Choose the folder to share.",
  "server.editor.error.name": "Name is required.",
  "server.editor.error.who": "Choose who can open it.",
  "server.editor.error.port": "Port is required.",
  "server.editor.error.username": "User name is required.",
  "server.editor.error.password": "Password is required.",
  "server.editor.missing.username": "a user name",
  "server.editor.missing.password": "a password",
  "server.warn.whom.network": "Anyone on your network",
  "server.warn.whom.there": "Anyone who reaches that machine",
  "server.warn.whom.address": "Anyone who reaches {addr}",
  "server.warn.download": "{whom} can get these files.",
  "server.warn.upload": "{whom} can get these files, change them and put files there.",
  "server.warn.password": "They need the password. Nothing is encrypted, the password neither.",
  "server.warn.noPassword": "Nobody is asked for a password, and nothing is encrypted.",
  "server.warn.tftp": "TFTP has no password, and nothing is encrypted.",
  "server.editor.missing.folder": "the folder",
  "server.editor.missing.who": "who can open it",
  "server.editor.missing.name": "a name",
  "server.editor.missing.port": "the port",
  "server.editor.missing.address": "the address",
  "workspace.tooltip.tab": "Opens {count} tab",
  "workspace.tooltip.tabs": "Opens {count} tabs",
  "workspace.tooltip.tabsInGroups": "Opens {count} tabs in {groups} groups",
  // A workspace whose imported commands and connections wait for confirmation (#8545).
  "workspace.tooltip.heldImport":
    "{count} imported command or connection waits for your confirmation",
  "workspace.tooltip.heldImports":
    "{count} imported commands or connections wait for your confirmation",
  // The active workspace (#6523).
  "workspace.tooltip.active": "Active: the open tabs come from this workspace",
  "workspace.activeMarker": "Active",
  // A folder's menu saves the open layout as a new workspace inside it (#9823).
  "workspace.folder.saveLayoutHere": "Save current layout here",
  "workspace.folder.count.one": "1 workspace",
  "workspace.folder.count.other": "{count} workspaces",
  "workspace.folder.containsActive": "Contains the active workspace",
  // The open tabs differ from the active workspace's saved layout (#8956).
  "workspace.changedMarker": "changed",
  "workspace.tooltip.changed": "The open tabs differ from the saved workspace",
  "workspace.update.matches": "Matches the saved workspace",
  // Leaving the active workspace (#8543): its settings stop applying, the tabs stay.
  "workspace.leave.palette": "Leave workspace: {name}",
  "workspace.leave.failed": "Couldn't leave workspace “{name}”",
  // Leave's Undo toast (#9801): Undo makes it active again without relaunching.
  "workspace.leave.done": "Left workspace “{name}”",
  "workspace.leave.changedNote": "Your changes to its tabs weren't saved into it.",
  "workspace.leave.undoFailed": "Couldn't return to workspace “{name}”",
  // Save current layout: a taken name warns before Save (#9802).
  "workspace.save.nameTaken": "A workspace named “{name}” exists. Saving will ask to replace it.",
  "workspace.show": "Show workspaces",
  // The active workspace's row does not launch it again (#9152).
  "workspace.showTabs": "Show tabs",
  "workspace.revert": "Revert to saved…",
  // Opening a workspace without ending the open tabs (#9152).
  "workspace.openInNewWindow": "Open in new window",
  "workspace.palette.newWindow": "{key}: new window",
  "workspace.saveCurrent.empty": "Open a tab first: an empty layout has nothing to launch",
  // A workspace launch on its way (#9276): its row's mark, the status bar, the toast.
  "workspace.state.launching": "Launching",
  "workspace.launching": "Launching {name}…",
  "workspace.launching.wait": "Wait for {name} to finish launching",
  "workspace.launching.ignored": "{name} is still launching",
  "workspace.launching.ignoredDetail": "termiHub opens one workspace at a time.",
  "workspace.launchCanceled": "Launch of {name} canceled",
  "workspace.launchCanceled.detail": "Saved passwords stayed locked, so nothing opened.",
  // A workspace that opens nothing (#9277): why, and the way to fix it.
  "workspace.noTabs.title": "Workspace {name} had no launchable tabs",
  "workspace.noTabs.empty": "It has no tabs.",
  "workspace.noTabs.deletedOne": "Its connection was deleted.",
  "workspace.noTabs.deletedMany": "Its {count} connections were deleted.",
  "workspace.noTabs.edit": "Edit workspace",
  "workspace.opensNothing.empty": "Opens nothing: it has no tabs",
  "workspace.opensNothing.deleted": "Opens nothing: its connections were deleted",
  // The workspace editor's layout designer (#8544).
  "workspace.layout.sideBySide": "Side by side",
  "workspace.layout.stacked": "Stacked",
  "workspace.layout.removePanel": "Remove panel",
  "workspace.layout.removePanelAndTabs": "Remove panel and its tabs",
  "workspace.layout.removeTab": "Remove tab",
  "workspace.layout.inlineConnection": "Inline connection",
  "workspace.layout.tabGone": "This tab will not open. Remove it and add another connection.",
  "workspace.deletedTab.pick": "Pick another connection…",
  "workspace.deletedTab.connection": "Connection",
  "workspace.deletedTab.reason": "Reason",
  "workspace.deletedTab.workspace": "Workspace",
  // After a pick in a deleted connection's placeholder (#9001).
  "workspace.deletedTab.opened": "Opened {name} in place of the deleted connection",
  "workspace.deletedTab.openedMany":
    "Opened {name} in {count} tabs in place of the deleted connection",
  "workspace.deletedTab.keepsRef": "{workspace} keeps the deleted connection until you update it",
  "workspace.deletedTab.useForAll": "Use for all {count} tabs",
  "workspace.layout.tabHeld": "Needs confirming on this machine before it runs or connects",
  // Arranging and repairing a layout in the designer (#9947).
  "workspace.layout.tabGoneNamed": "Connection “{name}” was deleted. This tab won't open.",
  "workspace.layout.tabGoneUnnamed": "Its connection was deleted. This tab won't open.",
  "workspace.layout.moveTab": "Move {name}",
  "workspace.layout.movedToPanel": "Moved {name} to panel {panel}, position {position} of {count}",
  "workspace.layout.emptyPanel": "No connections in this panel",
  "workspace.layout.addConnection": "Add connection",
  "agent.tooltip.address": "{user}@{host}:{port}",
  "agent.tooltip.version": "Agent version {version}",
  // An agent lost while the Connections view did not show it (#7128).
  "agent.lost.title": "Lost the connection to “{name}”",
  "agent.lost.show": "Show agent",
  // One name for an agent's own settings (#8517): its editor's heading, its
  // failed row's step and its error dialog's button. Its tab reads "Edit: <name>".
  "agent.action.edit": "Edit remote agent",
  // The agent editor's Default shell while the agent cannot list its shells (#8518).
  "agent.shells.offline": "{agent} is offline.",
  "agent.shells.offlineReason": "Connect the agent to list its shells.",
  "agent.shells.connecting": "Connecting to {agent}…",
  "agent.shells.connectingReason": "Its shells show here once the agent is connected.",
  "agent.shells.unsaved":
    "Save and connect the agent to pick from its shells; empty means auto-detect.",
  "agent.shells.none": "This agent lists no shells; type one or leave Auto-detect.",
  // The agent menu's New serial session ▸ (#9469): one row per port the agent
  // reports, then Other… for the line settings; off with a reason when the
  // agent reports no port.
  "agent.serial.new": "New serial session",
  "agent.serial.other": "Other…",
  "agent.serial.otherDescription": "Choose the port, baud rate and line settings",
  "agent.serial.none": "No serial port found on {agent}. Plug one in; the list refreshes.",
  "agent.serial.noneOldAgent":
    "No serial port found on {agent} when it connected. This agent is too old to look again: update it, or reconnect after plugging a port in.",
  // A remote agent in the command palette (#8516): its row, its actions and
  // the connections saved on it.
  "agent.palette.kind": "Remote agent",
  "agent.palette.words": "remote agent server",
  "agent.palette.updateRequired": "Update required",
  "agent.palette.item": "{item}: {name}",
  "agent.palette.edit": "Edit remote agent: {name}",
  "agent.palette.new": "New remote agent…",
  // An agent's action row leads with its name, the action at the end (#8737).
  "agent.palette.does.edit": "Edit",
  "agent.palette.on": "On {agent}",
  "recent.marker.pinned": "Pinned",
  "recent.tooltip.lastUsed": "Last used {when}",
  "recent.tooltip.uses": "Used {count} times",
  "recent.tooltip.saved": "Saved as a connection",
  // HTTP monitors and plugins (#5789).
  "monitor.tooltip.check": "{method} every {interval} · expects {status}",
  "monitor.tooltip.lastOk": "Last check: {status} in {latency} ms, {age}",
  "monitor.marker.down": "Down",
  "monitor.tooltip.runsOn": "Checks from {machine}",
  "monitor.marker.overdue": "Overdue",
  "monitor.marker.overdueDetail":
    "Overdue: last check was more than 2× the {interval} interval ago; this reading may be out of date",
  "monitor.reason.overdue": "No check since {time}.",
  // Its agent refused the start because it is not connected (#10222).
  "monitor.reason.agentOfflineNotStarted": "{agent} is not connected, so it did not start.",
  "monitor.marker.paused": "Paused",
  "monitor.marker.stopped": "Stopped",
  // The Monitors' counts and what pressing one shows (#9344), as Services'.
  "monitor.counts.down": "{count} down",
  "monitor.counts.notStarted": "{count} not started",
  "monitor.counts.lastCheckFailed": "{count} failed",
  "monitor.counts.overdue": "{count} overdue",
  "monitor.counts.agentOffline": "{count} offline",
  "monitor.only.down": "Only monitors that are down.",
  "monitor.only.notStarted": "Only monitors that did not start.",
  "monitor.only.lastCheckFailed": "Only monitors stopped after a failed check.",
  "monitor.only.overdue": "Only overdue monitors.",
  "monitor.only.agentOffline": "Only monitors whose agent is offline.",
  "plugin.tooltip.version": "Version {version}",
  "plugin.tooltip.author": "By {author}",
  "plugin.tooltip.id": "ID {id}",
  // A plugin's one on/off word and verb, as a schedule's (#8176).
  "plugin.state.on": "On",
  // A plugin the host switched off after it crashed: its own row word (#8176).
  "plugin.mark.crashed": "Crashed",
  "plugin.menu.switchOn": "Switch on",
  "plugin.menu.switchOff": "Switch off",
  // A plugin row's update item, as an agent's Update agent… (#9307).
  "plugin.menu.updateTo": "Update to v{version}…",
  "plugin.toggle.on": "Switch on {name}",
  "plugin.confirm.switchOff": "Switch off {name}?",
  // A plugin row's update mark and tooltip line (#6901, #7160, #8147).
  "plugin.row.updateAvailable": "Update available",
  "plugin.row.updateCheckFailed": "Update check failed",

  // ── Latest-output pill (#6752) ──────────────────────────────────────────
  // Shown while the user is scrolled up and new output arrived below.
  "terminal.latestOutput.label": "Latest output",
  "terminal.latestOutput.oneNewLine": "1 new line",
  "terminal.latestOutput.newLines": "{count} new lines",
  "terminal.latestOutput.ariaLabel": "Scroll to latest output, {lines} below",
  "terminal.latestOutput.announce": "New output below",
  // The shown terminal's bell chip in its corner (#9458), beside the bell glyph.
  "terminal.bell.chip": "Bell",
  // Terminal text size level (#6754), with the reset hint while it differs (#8498).
  "terminal.textSize.level": "Text {size} px",
  "terminal.textSize.resetHint": "{accelerator} resets",
  // The tab's mark while its text size differs from the setting (#8835).
  "terminal.textSize.badge": "{size} px",
  // The tab badge menu's reset (#9033), with Undo.
  "terminal.textSize.resetTo": "Reset to {size} px",
  // The tab menus' one Text size ▸ row (#8978), holding bigger, smaller and reset.
  "terminal.textSize.menu": "Text size",
  // Why the Text size ▸ Reset row is off (#9023): nothing differs to reset.
  "terminal.textSize.resetOff": "Already at the text size in Settings",
  // The size chip's word at a limit of the 8-32 px range (#9460).
  "terminal.textSize.largest": "largest",
  "terminal.textSize.smallest": "smallest",
  // Why Text size ▸ Bigger or Smaller is off at a limit (#9460).
  "terminal.textSize.biggerOff": "Already the largest text size, {size} px",
  "terminal.textSize.smallerOff": "Already the smallest text size, {size} px",
  // The tab menus' one Output ▸ row (#8978): Copy all, Save to file…, Open in editor.
  "terminal.session.menu": "Session",
  "terminal.output.menu": "Output",

  // ── Terminal toolbar (#5756) ────────────────────────────────────────────
  // Layout icons stay visible; session and automation actions live in the "…"
  // menu, and an active one shows as a chip beside the icons.
  "terminalToolbar.closePanel.named": "Close panel {pane}",
  "terminalToolbar.newTerminal.named": "New terminal in panel {pane}",
  "terminalToolbar.splitRight.named": "Split panel {pane} right",
  "terminalToolbar.splitDown.named": "Split panel {pane} down",
  "terminalToolbar.more": "More terminal actions",
  "automation.wait.message": "Type what the terminal asks for",
  "automation.wait.password": "Type your password",
  "automation.wait.stepNote":
    "The run pauses here until you press Continue above the terminal. It ends if you do not press it within 5 minutes. Cannot be started by a schedule, by a closing connection or by matching output.",
  "automation.wait.whenNote":
    "Step {step} waits for you. Started on connect, it ends after 5 minutes without Continue. It cannot be started by a schedule, on disconnect or on output match.",
  "automation.wait.title": "“{name}” waits for you in {tab}.",
  "automation.wait.then": "{message}, then Continue.",
  "automation.wait.passwordThen":
    "Type your password and press Enter in the terminal, then Continue.",
  "automation.wait.messageThen":
    "Type what the terminal asks for and press Enter there, then Continue.",
  "automation.wait.passwordHidden": "Show it, type your password and press Enter.",
  "automation.wait.messageHidden": "Show it and type what it asks for.",
  "automation.wait.hidden": "Show it first: {message}.",
  "automation.wait.show": "Show {tab}",
  "automation.wait.answered": "No password prompt any more. Press Continue to go on.",
  "automation.wait.until": "Stops at {time} if you do nothing.",
  "automation.wait.stillAsking":
    "The terminal still asks for a password. Type it and press Enter first, or the next keys go into the prompt.",
  "automation.wait.askedAgain":
    "The terminal asks for a password again, or it changed since. Type it and press Enter first. While it keeps changing, Continue cannot go on; Stop ends the run.",
  "automation.wait.checking": "Looking at what the terminal prints…",
  "automation.wait.unchecked":
    "It cannot be told yet whether the terminal asks for a password: it still prints. Look at it first, or the next keys may go into a prompt.",
  "automation.wait.elsewhere":
    "Another window or computer controls this terminal. Reclaim it first, then press Continue.",
  "automation.wait.note": "Waiting for you",
  "localProcess.terminal": "Terminal",
  "localProcess.terminals": "Terminals",
  "localProcess.terminalsShared": "{terminals} (one answer for all of them)",
  // A run refused because its terminal can't take input (#9029): its state in
  // the tab mark's words, and that state's action.
  "automation.refused.title": "Couldn't run “{name}”",
  "automation.refused.reason": "{subject} is not connected: {state}.",
  "automation.refused.noneConnected": "None of the selected terminals are connected.",
  "automation.refused.show": "Show {title}",
  "automation.refused.runOn": "Run on…",
  // Why a run stopped, in its History (#6042).
  "automation.stoppedBy": "“{name}” was started",
  "automation.stoppedHere": "“{name}” was started in this terminal",
  // Its tab closed or moved to another window (#9028): a stop, never a failure.
  "automation.stoppedClosed": "You closed {tab}",
  "automation.stoppedMoved": "{tab} moved to another window",
  // A target stopped while it waited for its turn (#6133).
  "automation.notRunBecause": "Not run: {why}",
  "automation.notRun": "Not run: it was stopped before its turn",
  "automation.wait.unattended":
    "It stops to let you type in the terminal, and nobody is there when it starts by itself. Nothing was typed.",
  "terminalToolbar.logging.start": "Log session output",
  "terminalToolbar.logging.stop": "Stop logging output",
  // The transcript holds secrets the session printed, too (#7761).
  "terminalToolbar.logging.description": "Saves everything the session prints to a file",
  "terminalToolbar.play.start": "Run automation…",
  "terminalToolbar.chip.broadcast": "Broadcasting",
  // Typing in a tab other than the source is not broadcast (#9114).
  "terminalToolbar.chip.broadcastFrom": "Broadcasting from “{source}”",
  "broadcast.terminals.one": "1 terminal",
  "broadcast.terminals.other": "{count} terminals",
  "broadcast.badge.source": "Broadcast source: what you type here goes to {terminals}",
  "broadcast.badge.target": "Receives broadcast input from “{source}”",
  "broadcast.badge.targetOffline": "Broadcast target, not connected: input is not sent",
  "broadcast.row.source": "Typing here",
  "broadcast.row.target": "Connected",
  "broadcast.row.targetOffline": "Not connected: input is not sent",
  "broadcast.row.notConnected": "Not connected",
  "broadcast.scope.all": "All terminals in this tab group {count}",
  "broadcast.scope.panel": "All in this panel {count}",
  "broadcast.scope.group": "Group {name} {count}",
  "broadcast.scope.count": "({connected})",
  "broadcast.scope.countOffline": "({connected}, +{offline} not connected)",
  "broadcast.scope.start": "Start broadcast ({connected})",
  "broadcast.activeScope.all": "Scope: All terminals in this tab group",
  "broadcast.activeScope.panel": "Scope: All in this panel",
  "broadcast.activeScope.custom": "Scope: Custom selection",
  "broadcast.menu.add": "Add to broadcast",
  "broadcast.menu.remove": "Remove from broadcast",
  "broadcast.pill.all": "Broadcast ({terminals})",
  "broadcast.pill.partial": "Broadcast ({connected}/{total} connected)",
  "broadcast.pill.allTooltip":
    "Broadcasting what you type in the source to every target. Click to see the targets or stop.",
  "broadcast.pill.partialTooltip":
    "Broadcast is active, but only {connected} of {total} terminals are connected: the others do not get your input. Click to see the targets or stop.",
  "broadcast.pill.noneTooltip":
    "Broadcast is active but no targets are connected: input is dropped until one reconnects. Click to see the targets or stop.",
  "broadcast.notice.heading": "Broadcast is typed from “{source}”.",
  "broadcast.notice.detail": "What you type here goes to this terminal only.",
  "broadcast.notice.typeHere": "Type from here",
  "broadcast.notice.stop": "Stop broadcast",
  // A control like the recording chip: it says what a click does (#8817).
  "terminalToolbar.chip.logging": "Stop logging",
  "terminalToolbar.chip.loggingFailing": "Stop logging (writes failing)",
  "terminalToolbar.chip.loggingTo": "Logging this session to {file}. Click to stop.",
  "terminalToolbar.chip.loggingFailed":
    "Couldn't write to {file}: {error}. Output since then is missing. Click to stop logging.",
  "terminalToolbar.chip.recording": "Stop recording",
  "terminalToolbar.chip.recordingIn": "Stop recording in {tab}",
  "recording.leaveOut":
    "Leave it out. The run pauses here until you typed it and pressed Continue. Cannot be started by a schedule, by a closing connection or by matching output.",
  "recording.noEnter": "It ends without Enter: the last line is typed but not sent.",
  "recording.secretUnknown":
    "Some of what you typed may be a password: the terminal was still printing.",
  "recording.secretAt": "You typed at a password prompt ({prompts}).",
  "recording.secretStored": "An automation stores what it types unencrypted.",
  "recording.promptNote":
    "Password prompt: what you type now is kept out of the recording. When saving you decide whether to store it.",
  "terminalToolbar.chip.recordingPaused": "Stop recording (not connected)",
  "terminalToolbar.chip.recordingStopping": "Stopping…",
  "terminalToolbar.chip.playback": "Stop “{name}” ({percent} % typed)",
  "terminalToolbar.chip.playbackSeveral": "Stop “{name}” in {count} terminals",
  "terminalToolbar.chip.run": "Stop “{name}” ({progress})",
  // ── What a bare-word choice means (choiceHelp.ts, #6036) ────────────────
  // Same shape as the tunnel types: a summary for the line under the choice,
  // then what it is, how it works and when to pick it.
  "choice.parity.none.summary": "Must match the device; most devices use None",
  "choice.parity.none.lead": "Each character is sent without an extra check bit.",
  "choice.parity.none.how":
    "If it does not match the device, characters arrive garbled or not at all.",
  "choice.parity.none.example": "Most devices use 8 data bits, no parity and 1 stop bit (8N1).",
  "choice.parity.odd.summary":
    "Must match the device. Odd: one extra bit per character makes the count of 1s odd",
  "choice.parity.odd.lead": "Each character gets one extra bit, so the number of 1 bits is odd.",
  "choice.parity.odd.how":
    "If it does not match the device, characters arrive garbled or not at all.",
  "choice.parity.odd.example": "Only when the device's manual says odd parity, such as 7O1.",
  "choice.parity.even.summary":
    "Must match the device. Even: one extra bit per character makes the count of 1s even",
  "choice.parity.even.lead": "Each character gets one extra bit, so the number of 1 bits is even.",
  "choice.parity.even.how":
    "If it does not match the device, characters arrive garbled or not at all.",
  "choice.parity.even.example": "Only when the device's manual says even parity, such as 7E1.",
  "choice.flowControl.none.summary": "Nothing pauses the data; the usual choice",
  "choice.flowControl.none.lead": "Data is sent as fast as the baud rate allows.",
  "choice.flowControl.none.how":
    "Right for consoles and most devices; a device too slow to keep up loses characters.",
  "choice.flowControl.none.example": "The console port of a router or a development board.",
  "choice.flowControl.hardware.summary":
    "RTS/CTS wires pause the sender. Pick it if the device's manual says RTS/CTS",
  "choice.flowControl.hardware.lead":
    "Each side tells the other to wait on its own wire: termiHub on RTS, the device on CTS.",
  "choice.flowControl.hardware.how":
    "The cable must connect RTS and CTS; with a three-wire cable nothing may be sent at all.",
  "choice.flowControl.hardware.example": "Modems, and devices whose manual says RTS/CTS.",
  "choice.flowControl.software.summary":
    "XON/XOFF characters pause the sender. Pick it if the manual says XON/XOFF; text only",
  "choice.flowControl.software.lead":
    "The receiving side sends XOFF (Ctrl+S) to pause and XON (Ctrl+Q) to go on.",
  "choice.flowControl.software.how":
    "Works over three wires, but those two characters can no longer be sent as data, so not for binary transfers.",
  "choice.flowControl.software.example": "Older terminals, and devices whose manual says XON/XOFF.",
  "choice.preferredEncoding.zrle.summary": "Compressed; the usual choice",
  "choice.preferredEncoding.zrle.lead":
    "ZRLE compresses the picture and is the usual choice: it stays quick over a network.",
  "choice.preferredEncoding.zrle.how": "It costs a little processor time on both sides.",
  "choice.preferredEncoding.zrle.example": "Any server you reach over a network.",
  "choice.preferredEncoding.raw.summary":
    "Uncompressed; only for a very fast link. Slow? Choose ZRLE",
  "choice.preferredEncoding.raw.lead": "Every pixel is sent as it is, without compression.",
  "choice.preferredEncoding.raw.how":
    "A full HD screen is about 8 MB each time all of it changes, so a slow link stutters.",
  "choice.preferredEncoding.raw.example":
    "A server on this computer or a fast local network, or one whose ZRLE shows errors.",
  "choice.securityMode.auto.summary":
    "Recommended: termiHub and the server agree on the best both have. Start here",
  "choice.securityMode.auto.lead":
    "termiHub and the server settle on the strongest security they both support.",
  "choice.securityMode.auto.how": "That is usually NLA; an older server may settle on TLS.",
  "choice.securityMode.auto.example": "Will not connect? Try Auto, then TLS.",
  "choice.securityMode.nla.summary":
    "Your password is checked before the remote desktop opens. A server without NLA is refused",
  "choice.securityMode.nla.lead":
    "Network Level Authentication: the server checks who you are before it starts a session.",
  "choice.securityMode.nla.how":
    "The connection is encrypted, a stranger never gets a sign-in screen, and termiHub never falls back to a server without NLA.",
  "choice.securityMode.nla.example": "Current Windows and Windows Server use this by default.",
  "choice.securityMode.tls.summary":
    "Encrypted; you sign in on the remote login screen. Try this if NLA is refused",
  "choice.securityMode.tls.lead": "The connection is encrypted with TLS, without NLA.",
  "choice.securityMode.tls.how":
    "The server starts a session and shows its own login screen before it knows who you are.",
  "choice.securityMode.tls.example": "A server that has NLA turned off, or refuses it.",
  "choice.scaleMode.fit.summary": "Shrinks or grows the remote desktop to fit this tab",
  "choice.scaleMode.fit.lead":
    "The whole remote desktop is scaled to fit this tab, keeping its shape.",
  "choice.scaleMode.fit.how":
    "The remote keeps its own size; only the picture here is made bigger or smaller.",
  "choice.scaleMode.fit.example": "Seeing all of a large desktop in a small tab.",
  "choice.scaleMode.pixel.summary": "One remote pixel per screen pixel; scrolls when larger",
  "choice.scaleMode.pixel.lead": "The remote desktop is shown at its own size, never scaled.",
  "choice.scaleMode.pixel.how":
    "A desktop larger than this tab scrolls; a smaller one has a border.",
  "choice.scaleMode.pixel.example":
    "Reading small text sharply, or checking a design pixel by pixel.",
  "choice.scaleMode.match.summary": "The remote desktop takes this tab's size and follows it",
  "choice.scaleMode.match.lead":
    "termiHub asks the server to change the remote desktop to this tab's size.",
  "choice.scaleMode.match.how":
    "Each time the tab is resized the remote follows, if Resolution is “Dynamic” and the server allows it.",
  "choice.scaleMode.match.example": "Working full time in the remote desktop, as if it were local.",
  "choice.resolutionMode.server.summary": "Keeps the size the server chose",
  "choice.resolutionMode.server.lead": "The remote desktop keeps the size its server set.",
  "choice.resolutionMode.server.how":
    "termiHub never asks for another size; Scale mode fits it into this tab.",
  "choice.resolutionMode.server.example":
    "A server that does not allow clients to change its size.",
  "choice.resolutionMode.dynamic.summary": "Follows this tab's size",
  "choice.resolutionMode.dynamic.lead": "The remote desktop changes its size to match this tab.",
  "choice.resolutionMode.dynamic.how":
    "It resizes only with Scale mode “Resize remote to tab”, on a server that allows clients to resize it.",
  "choice.resolutionMode.dynamic.example": "A remote desktop you work in like a local one.",
  "choice.resolutionMode.fixed.summary": "Always the width and height below",
  "choice.resolutionMode.fixed.lead":
    "The remote desktop always has the width and height set below.",
  "choice.resolutionMode.fixed.how":
    "Resizing the tab never changes it; Scale mode fits it into this tab instead.",
  "choice.resolutionMode.fixed.example":
    "An application that needs one exact screen size, such as 1920 × 1080.",
  "choice.monitors.single.summary": "One monitor; the usual choice",
  "choice.monitors.single.lead": "The remote desktop has one monitor.",
  "choice.monitors.single.how": "Its size follows Resolution and Scale mode.",
  "choice.monitors.single.example": "Most sessions, on one screen or many.",
  "choice.monitors.all.summary": "One remote monitor per display of this computer",
  "choice.monitors.all.lead":
    "The remote desktop gets one monitor for each display of this computer.",
  "choice.monitors.all.how":
    "The layout keeps its size instead of following the tab; the toolbar switches between all monitors and one.",
  "choice.monitors.all.example":
    "Using every screen of a multi-monitor desk. A server without multi-monitor support shows one wide monitor.",
  "choice.monitors.custom.summary": "A set number of side-by-side monitors",
  "choice.monitors.custom.lead":
    "The remote desktop gets the number of side-by-side monitors set below.",
  "choice.monitors.custom.how":
    "Each is the size of this computer's main display, and the layout does not follow the tab.",
  "choice.monitors.custom.example":
    "Two remote monitors on a laptop. A server without multi-monitor support shows one wide monitor.",
  "remoteDesktop.resolutionScaleNote": "Resizes only with Scale mode “Resize remote to tab”.",
  "remoteDesktop.resolutionScaleNote.switch": "Switch",
  "remoteDesktop.resolutionScaleNote.switchLabel": "Switch Scale mode to “Resize remote to tab”",
  "choice.sshAuthMethod.key.summary": "A private key file on this computer; the usual choice",
  "choice.sshAuthMethod.key.lead":
    "termiHub signs in with a private key file, such as ~/.ssh/id_ed25519.",
  "choice.sshAuthMethod.key.how": "The server must list its public key in ~/.ssh/authorized_keys.",
  "choice.sshAuthMethod.key.example":
    "Most servers, and any key made with ssh-keygen or Generate new key.",
  "choice.sshAuthMethod.password.summary":
    "The account password; the server must allow password login",
  "choice.sshAuthMethod.password.lead":
    "You sign in with the password of the account on the server.",
  "choice.sshAuthMethod.password.how":
    "Many servers turn password login off; then use an SSH key or Keyboard-interactive.",
  "choice.sshAuthMethod.password.example": "A new server or device that has no key set up yet.",
  "choice.sshAuthMethod.agent.summary": "Keys already loaded in your running ssh-agent (ssh-add)",
  "choice.sshAuthMethod.agent.lead":
    "termiHub asks the SSH agent running on this computer to sign in with the keys it holds.",
  "choice.sshAuthMethod.agent.how":
    "Load a key with ssh-add first; the private key and its passphrase stay with the agent.",
  "choice.sshAuthMethod.agent.example":
    "Keys you already use with ssh, or keys a password manager offers as an SSH agent.",
  "choice.sshAuthMethod.keyboard-interactive.summary":
    "The server asks questions, such as a one-time code",
  "choice.sshAuthMethod.keyboard-interactive.lead":
    "The server asks one or more questions, and termiHub shows each one for you to answer.",
  "choice.sshAuthMethod.keyboard-interactive.how":
    "It covers one-time codes, two-factor login and other questions the server's PAM asks.",
  "choice.sshAuthMethod.keyboard-interactive.example":
    "A server that asks for a verification code from an authenticator app.",
  "choice.jumpHostSource.saved.summary": "An SSH connection you saved",
  "choice.jumpHostSource.saved.lead":
    "Saved connection: the hop reuses a saved SSH connection, with its host, user and sign-in.",
  "choice.jumpHostSource.saved.how":
    "If you change that connection, every connection going through it changes too.",
  "choice.jumpHostSource.saved.example": "Pick this when several connections share one gateway.",
  "choice.jumpHostSource.inline.summary": "Type this hop's details here",
  "choice.jumpHostSource.inline.lead":
    "Inline configuration: only this connection uses these details; saved connections are not affected.",
  "choice.jumpHostSource.inline.how": "You type the hop's host, user and sign-in below.",
  "choice.jumpHostSource.inline.example": "Pick this for a gateway only this connection needs.",
  "choice.jumpHostSource.saved.chosen":
    "This hop reuses the saved connection below. If you change it, every connection going through it changes too.",
  "choice.jumpHostSource.inline.chosen":
    "Only this connection uses these details. Saved connections are not affected.",
  "choice.agentBinarySource.github.summary": "The released agent; the usual choice",
  "choice.agentBinarySource.github.lead":
    "termiHub downloads the agent released with this version of termiHub.",
  "choice.agentBinarySource.github.how":
    "It is built for the system shown above. To pick another build, open Details.",
  "choice.agentBinarySource.github.example": "Pick this unless you were asked to test a build.",
  "choice.agentBinarySource.branch.summary": "A test build of a branch",
  "choice.agentBinarySource.branch.lead":
    "termiHub downloads the agent built from a branch of the termiHub project.",
  "choice.agentBinarySource.branch.how":
    "Type the branch name; a branch that has no build yet cannot be downloaded.",
  "choice.agentBinarySource.branch.example": "Trying a fix before it is released.",
  "choice.agentBinarySource.local.summary": "An agent file on this computer",
  "choice.agentBinarySource.local.lead":
    "termiHub copies an agent file you already have to the machine.",
  "choice.agentBinarySource.local.how":
    "It must be built for the system shown above, or it will not start.",
  "choice.agentBinarySource.local.example": "No internet here, or an agent you built yourself.",
  // How far each source is trusted, said before it is picked (#7879). A dev
  // build names its dev channel instead of "the released agent".
  "choice.agentBinarySource.github.trust": "Signed by termiHub; checked before install",
  "choice.agentBinarySource.github.devSummary": "The latest {channel} dev build; the usual choice",
  "choice.agentBinarySource.github.devTrust":
    "Dev build ({channel}): checked against the dev key before install",
  "choice.agentBinarySource.branch.trust": "Not signed: the agent is marked Unverified",
  "choice.agentBinarySource.local.trust":
    "Verified only if a .sig file sits next to it; otherwise you confirm it",
  // ── Reopening tabs at startup (#7078) ──────────────────────────────────
  // "Session" is one live shell or connection (the quit dialog's word); what
  // comes back at startup is the tabs. Reopened tabs connect again: shells and
  // programs start fresh, only background sessions on a remote agent reattach.
  // ── Backup restore preview (BackupSectionRow) ───────────────────────────
  // Settings is replace-only. The row says the backup holds them: "Not
  // included" read as "this backup has none" (#7248). What ticking does is said
  // once, in the line below (#7622); what Replace does, once under the list (#7956).
  "backupRestore.settings.inBackup": "In this backup",
  "restore.prompt.title": "Reopen your last tabs?",
  "restore.prompt.description": "Choose which tabs to reopen.",
  "restore.prompt.message.one": "termiHub closed with 1 tab open:",
  "restore.prompt.message.other": "termiHub closed with {count} tabs open:",
  "restore.prompt.note":
    "Shells, remote desktops and other connections start fresh: programs that were running are not restarted. Background sessions on a remote agent reattach.",
  "restore.prompt.reattachesHint":
    "A background session on a remote agent. It kept running, and the tab reattaches to it.",
  // A tab whose target is unreachable for no known reason (#9804).
  "restore.prompt.unreachable": "unavailable",
  "restore.prompt.confirm": "Reopen",
  "restore.prompt.confirmSelected": "Reopen {count} selected",
  "restore.prompt.confirmNone": "Reopen selected",
  "restore.prompt.nothingChosen": "Tick at least one tab to reopen it.",
  "restore.prompt.cancel": "Start fresh",
  "restore.prompt.tabCheckbox": "Reopen {title}",
  "restore.prompt.windowCheckbox": "Reopen the tabs of {window}",
  // After a crash the prompt says why the tabs closed (#8573).
  "restore.prompt.crash.title": "Reopen your tabs from before the crash?",
  "restore.prompt.crash.message.one": "termiHub quit unexpectedly with 1 tab open:",
  "restore.prompt.crash.message.other": "termiHub quit unexpectedly with {count} tabs open:",
  // "Always" asks instead after a crash, and says why (#9369).
  "restore.prompt.crash.askedInstead":
    "termiHub quit unexpectedly last time, so it asks before reopening. Choose which tabs to reopen.",
  // ── Restore summary (raiseRestoreSummary, #1146 / #9799) ───────────────
  // Worded for what placed the tabs: the startup restore, a workspace launch
  // (named) or the bulk "Reconnect failed tabs".
  "restore.summary.restored.one": "Restored 1 tab",
  "restore.summary.restored.other": "Restored {count} tabs",
  "restore.summary.restored.partial":
    "Restored {restored} of {total} tabs — {failed} could not reconnect",
  "restore.summary.opened.one": "Opened {name} · 1 tab",
  "restore.summary.opened.other": "Opened {name} · {count} tabs",
  "restore.summary.opened.partial":
    "Opened {restored} of {total} tabs of {name} — {failed} couldn't connect",
  "restore.summary.openedUnnamed.one": "Opened 1 tab",
  "restore.summary.openedUnnamed.other": "Opened {count} tabs",
  "restore.summary.openedUnnamed.partial":
    "Opened {restored} of {total} tabs — {failed} couldn't connect",
  "restore.summary.reconnected.one": "Reconnected 1 tab",
  "restore.summary.reconnected.other": "Reconnected {count} tabs",
  "restore.summary.reconnected.partial":
    "Reconnected {restored} of {total} tabs — {failed} still failing",
  // ── Crash notice on the next start (CrashReportNotice, #8573) ──────────
  // It says plainly what happened and what became of the tabs, per restore mode.
  "crash.notice.title": "termiHub quit unexpectedly last time.",
  "crash.notice.saved": "A crash report was saved on this computer. Nothing was sent anywhere.",
  "crash.notice.tabs.reopened.one": "Your tab was reopened; its shell started fresh.",
  "crash.notice.tabs.reopened.other": "Your {count} tabs were reopened; shells started fresh.",
  "crash.notice.tabs.asked.one": "Choose whether to reopen your tab from before the crash.",
  "crash.notice.tabs.asked.other":
    "Choose which of your {count} tabs from before the crash to reopen.",
  "crash.notice.tabs.notReopened.one":
    "Your tab from last time was not reopened, as set in Settings ▸ Sessions.",
  "crash.notice.tabs.notReopened.other":
    "Your {count} tabs from last time were not reopened, as set in Settings ▸ Sessions.",
  // What "Don't ask again" stores is said under it (#8547): Reopen stores
  // "Always", which reopens every tab, not the ticked subset.
  "restore.prompt.remember": "Don't ask again",
  "restore.prompt.rememberHint.all":
    "With Reopen, termiHub reopens all tabs at every start without asking. With Start fresh, it never reopens them.",
  "restore.prompt.rememberHint.partial":
    "With Reopen, termiHub reopens all tabs at every start, not only the ticked ones. With Start fresh, it never reopens them.",
  "restore.prompt.selectAll.one": "tab",
  "restore.prompt.selectAll.many": "tabs",
  "restore.setting.label": "Reopen last tabs on startup",
  "restore.setting.hint":
    "What happens to the tabs and layout from last time when termiHub starts.",
  "restore.setting.help":
    "Never starts with no tabs; Ask each time lets you choose which tabs to reopen; Always reopens them without asking, except after a crash. Shells start fresh; background sessions on a remote agent reattach. Tabs that can no longer connect show as disconnected.",
  "restore.setting.description":
    "Never, ask, or always reopen the tabs and layout from last time when termiHub starts. Shells start fresh; background sessions reattach",
  // ── Copying network tool results (#7087) ───────────────────────────────
  // Copy sits beside Export: plain text, the summary first, then the table
  // tab-separated so it pastes as a table into a sheet.
  "network.copy.button": "Copy",
  "network.copy.tooltip": "Copy the results as text",
  "network.copy.results.done": "Copied the results",
  "network.copy.results.failed": "Couldn't copy the results",
  "network.copy.address": "Copy address",
  "network.copy.address.done": "Copied the address",
  "network.copy.value": "Copy value",
  "network.copy.value.done": "Copied the value",
  "network.copy.row": "Copy row",
  "network.copy.row.done": "Copied the row",
  "network.copy.failed": "Couldn't copy",
  // The "Run on" control of a network tool tab (#7090). The select is named
  // after the tool's display name, never its id; the scope and the agent's
  // state are separate statements, the state worded as on the Services rows.
  "networkTool.runOn.label": "Run on",
  "networkTool.runOn.selectName": "Run {tool} on",
  "networkTool.runOn.tabOnly": "This tab only",
  "networkTool.runOn.agentOffline": "{agent} is offline.",
  "networkTool.runOn.agentConnecting": "Connecting to {agent}…",
  "networkTool.runOn.agentOfflineReason":
    "Connect the agent to run here, or choose another place to run on.",
  "networkTool.runOn.agentConnectingReason": "The tool can run here once the agent is connected.",
  // Disconnect and Shut down agent (#7123). Shutting the agent down ends its
  // tabs and stops its tunnels and services, but background sessions are
  // detached, not stopped: they keep running and reattach on the next connect.
  // An Unverified agent (#7776) says how to fix it and offers the fix (#7880).
  "agent.unverified.description":
    "Unverified: installed from a file termiHub could not check. Replace it with a verified agent from the row menu.",
  "agent.replaceUnverified.label": "Replace with verified agent…",
  "agent.disconnect.label": "Disconnect",
  // Disconnect and Shut down say how they differ (#8522): Disconnect leaves the
  // agent running; Shut down stops it on the host.
  "agent.disconnect.description": "Only this termiHub disconnects; the agent keeps running.",
  "agent.shutdown.label": "Shut down agent…",
  "agent.shutdown.description": "Stops the agent on the host.",
  "agent.shutdown.stopsAgent": "This stops the agent on the host.",
  "agent.shutdown.confirm.title": "Shut down the agent on “{agent}”?",
  "agent.shutdown.confirm.label": "Shut down",
  "agent.shutdown.ariaLabel": "Shut down the agent on “{agent}”",
  "agent.shutdown.tabs.one": "{tabs} on it ends.",
  "agent.shutdown.tabs.other": "{tabs} on it end.",
  "agent.shutdown.stops.one": "Its {what} stops.",
  "agent.shutdown.stops.other": "Its {what} stop.",
  "agent.shutdown.background.one":
    "1 background session keeps running and reattaches when you connect again.",
  "agent.shutdown.background.other":
    "{count} background sessions keep running and reattach when you connect again.",
  "agent.shutdown.nothing": "No tabs, tunnels, services or background sessions run on it.",
  "agent.shutdown.toast.title": "Shut down the agent on “{agent}”",
  "agent.shutdown.toast.background.one": "1 background session keeps running.",
  "agent.shutdown.toast.background.other": "{count} background sessions keep running.",
  "agent.shutdown.failed": "Couldn't shut down the agent on “{agent}”",
  // Stopping background sessions from the agent's lists (#7124).
  "agent.session.open": "Open in a tab",
  // A session a tab here already shows: the verb brings that tab forward (#9172).
  "agent.session.show": "Show tab",
  // The marker on an Active sessions row an open tab shows (#5960).
  "agent.session.inTab": "Open in a tab",
  // The tab's status mark on a session row (#7498): its state, then where it is.
  "agent.session.inTabState": "{state}, open in a tab",
  // The heading over an agent's live sessions; sessions whose tab ended list
  // under the shared "Session ended" word instead (#7484).
  "agent.sessions.active": "Active sessions",
  "agent.session.stop": "Stop session…",
  "agent.session.stopFailed": "Couldn't stop “{name}”",
  "agent.sessions.stopFailed.one": "Couldn't stop 1 session on “{agent}”",
  "agent.sessions.stopFailed.other": "Couldn't stop {count} sessions on “{agent}”",
  "runningSessions.listFailed": "Couldn't list running sessions",
  "runningSessions.retry": "Retry",
  "runningSessions.stopAll": "Stop all…",
  "runningSessions.stopOther.title": "Stop a session another termiHub uses?",
  "runningSessions.stopOther.message":
    "Another termiHub is using “{name}”. Stopping it ends it there too.",
  "runningSessions.stopAll.title": "Stop all sessions on “{agent}”?",
  "runningSessions.stopAll.message": "{count} sessions running on “{agent}” will end.",
  "runningSessions.stopAll.others.one": "1 of them is used by another termiHub and ends there too.",
  "runningSessions.stopAll.others.other":
    "{count} of them are used by another termiHub and end there too.",
  // Who holds a running session (#7127): "another termiHub", never "another
  // desktop" or "another host" ("host" is the agent's machine).
  "runningSessions.holder.self": "Open in this termiHub",
  "runningSessions.holder.other": "Open in another termiHub",
  "runningSessions.holder.none": "Unattached",
  "runningSessions.takeOver": "Take over…",
  "runningSessions.takeOver.message":
    "Another termiHub is using this session. Taking it over moves control here; the other termiHub can reclaim it.",
  // Other termiHubs connected to the same agent during an update (#7127).
  "agent.update.othersTold.one": "1 other termiHub was told. The agent reconnects on its own.",
  "agent.update.othersTold.other":
    "{count} other termiHubs were told. The agent reconnects on its own.",
  "agent.update.othersConnected.one": "1 other termiHub is connected to this agent:",
  "agent.update.othersConnected.other": "{count} other termiHubs are connected to this agent:",
  "agent.update.othersNone": "No other termiHub is connected. The update starts right away.",
  "agent.update.othersJoined.one":
    "1 other termiHub connected since this opened. Check the list and confirm again.",
  "agent.update.othersJoined.other":
    "{count} other termiHubs connected since this opened. Check the list and confirm again.",
  "agent.update.notifyOthers": "Tell other termiHubs and update",
  "agent.update.byOther": "{agent} is being updated by another termiHub…",
  // A refused or failed agent update (#7882): every next step can succeed.
  "agent.update.next.nothingToDo": "Nothing to do.",
  "agent.update.next.setUpAgain": "Set the agent up again from this termiHub.",
  "agent.update.next.exportLog":
    "Export diagnostics to read the agent's log, or set the agent up again.",
  "agent.update.next.readLogPath":
    "Read its log in ~/.config/termihub-agent/logs on the host, or set the agent up again.",
  "agent.update.downgrade.versions": "The agent runs v{current}, newer than v{target}.",
  "agent.update.downgrade.plain": "The agent is newer than this update.",
  "agent.update.downgrade.title": "No update needed on {agent}",
  "agent.update.diskFull.summary": "The host's disk is full.",
  "agent.update.diskFull.next": "Free some space on the host, then update again.",
  "agent.update.noWriteAccess.summary":
    "termiHub can't write to the agent's install folder on the host.",
  "agent.update.noWriteAccess.next":
    "Set the agent up again with an install path in your home folder, such as ~/.local/bin/termihub-agent.",
  "agent.update.exportDiagnostics": "Export diagnostics…",
  // The update strip once a version was refused (#7882).
  "agent.update.refused.signature.title": "v{version} was refused: signature check failed",
  // A bad signature means the offered file can't be trusted: setup installs a
  // copy this termiHub verifies itself (#8259), so the toast and the strip both say it.
  // It names only a step the strip and the toast offer a button for (#9169).
  "agent.update.refused.signature.next":
    "Set the agent up again from this termiHub to install a verified copy.",
  "agent.update.refused.downgrade.title": "v{version} was not installed",
  "agent.update.refused.unauthorized.title": "v{version} was refused: not allowed",
  "agent.update.refused.noWriteAccess.title": "v{version} could not be installed: no write access",
  "agent.update.refused.rolledBack.title": "v{version} did not start",
  "agent.update.refused.rolledBack.lead": "The previous version runs again.",
  "agent.update.refused.rolledBack.next":
    "Set the agent up again, or export diagnostics to read its log.",
  "agent.update.refused.setup": "Set up agent…",
  "agent.update.refused.dismiss": "Dismiss",
  "agent.update.refused.region": "Refused update for {agent}",
  // An update waiting on sessions that may never close (#7883): end them and
  // update now, after a confirm that names every session that ends.
  "agent.update.stopNow": "Stop sessions and update now…",
  "agent.update.stopNow.title.one": "Stop 1 session and update “{agent}”?",
  "agent.update.stopNow.title.other": "Stop {count} sessions and update “{agent}”?",
  "agent.update.stopNow.lead.one": "This session ends, then the agent restarts into v{version}:",
  "agent.update.stopNow.lead.other": "These sessions end, then the agent restarts into v{version}:",
  "agent.update.stopNow.item": "{name} · {holder}",
  "agent.update.stopNow.confirm": "Stop sessions and update",
  "agent.update.stopNow.listFailed": "Couldn't list the sessions on “{agent}”",
  "agent.update.stopNow.unsupported":
    "This agent is too old to list its sessions. Stop them from their tabs, then update.",
  // What a waiting update waits for (#7883): "Waits for 2 sessions (1
  // unattached, 1 in another termiHub)." The count opens Running sessions….
  "agent.update.waitsFor.count.one": "1 session",
  "agent.update.waitsFor.count.other": "{count} sessions",
  "agent.update.waitsFor.self": "{count} open here",
  "agent.update.waitsFor.none": "{count} unattached",
  "agent.update.waitsFor.other": "{count} in another termiHub",
  // A root service from the removed "Install as service" option that the
  // update could not remove (#7774).
  // The title names the risk: info is the strongest non-error toast tone (#7821).
  // The agent row's strip keeps it and its ways out (#7858).
  "agent.update.legacyService.title":
    "A root service from an earlier setup is still running on {agent}",
  "agent.update.legacyService.next":
    "It runs the agent as root. The agent's row keeps this warning until the service is gone.",
  // The strip under the agent row while that root service is there (#7858).
  "agent.legacyService.region": "Root service on {agent}",
  "agent.legacyService.title": "A root service from an earlier setup is still running",
  "agent.legacyService.note":
    "It runs the agent as root. Set up agent removes it and asks for your sudo password.",
  "agent.legacyService.showCommand": "Or remove it as root",
  "agent.legacyService.setup": "Set up agent…",
  "agent.legacyService.copy": "Copy command",
  // The strip's Copy command in its agent row's menu, away from the strip (#9377).
  "agent.legacyService.copyCommand": "Copy the root command",
  "agent.legacyService.copied": "Root command copied to clipboard",
  "agent.legacyService.copyFailed": "Couldn't copy the root command",
  "runningSessions.stopAll.confirm": "Stop all",
  // Deleting an agent leaves what it runs on its host (#7124).
  "agent.delete.title": "Delete agent “{agent}”?",
  "agent.delete.connected": "Deleting it also disconnects it.",
  "agent.delete.keeps":
    "{what} keep running on {host}, and termiHub can no longer reach them. The agent stays installed there.",
  "agent.delete.keeps.one":
    "{what} keeps running on {host}, and termiHub can no longer reach it. The agent stays installed there.",
  "agent.delete.keeps.unknown":
    "Whatever it runs on {host} keeps running there, and the agent stays installed there. Connect first to see what runs.",
  "agent.delete.keeps.nothing": "The agent stays installed on {host}.",
  "agent.delete.stopFirst": "Stop and delete ends them first.",
  // The connections saved on the agent live on its host (#10132).
  "agent.delete.saved":
    "Its {count} saved connections stay on {host} and come back if you add this agent again.",
  "agent.delete.saved.one":
    "Its saved connection stays on {host} and comes back if you add this agent again.",
  "agent.delete.saved.unknown":
    "Its saved connections stay on {host} and come back if you add this agent again.",
  // The Undo toast after Stop and delete: Undo brings back the agent only (#10132).
  "agent.delete.stopped": "Its sessions were stopped. Undo brings back the agent only.",
  "agent.delete.confirm": "Delete",
  "agent.delete.stopAndDelete": "Stop and delete",
  "agent.delete.stopFailed": "Couldn't stop what “{agent}” runs, so it was not deleted",
  // ── A setting's default marker (#5632, #7893) ───────────────────────────
  // Muted text while a setting follows its built-in default; a ghost button
  // once it is changed. Every select, switch and number field shows one.
  "settings.default.tag": "Default",
  "settings.default.reset": "Reset to default",
  "settings.default.resetLabel": "Reset {name} to the default",
  "settings.default.resetLabelWithValue": "Reset {name} to the default ({value})",
  // A switch's default value, named in the reset button's accessible name.
  "settings.default.on": "on",
  "settings.default.off": "off",
  // ── Connections that keep their own terminal setting (#7894) ────────────
  // A quiet line above a global setting while saved connections set their own
  // value, so a change that does not reach them is not a surprise.
  "settings.connectionOverride.one": "1 connection uses its own {setting} and keeps it.",
  "settings.connectionOverride.many": "{count} connections use their own {setting} and keep it.",
  "settings.connectionOverride.show": "Show",
  "settings.connectionOverride.hide": "Hide",
  "settings.connectionOverride.showLabel": "Show the connections that use their own {setting}",
  "settings.connectionOverride.listLabel": "Connections that use their own {setting}",
  "settings.connectionOverride.onAgent": "{name} on {agent}",
  "settings.connectionOverride.openLabel": "Edit connection {name}",
  "settings.connectionOverride.setting.fontFamily": "font family",
  "settings.connectionOverride.setting.fontSize": "font size",
  "settings.connectionOverride.setting.lineHeight": "line height",
  "settings.connectionOverride.setting.scrollbackBuffer": "scrollback buffer",
  "settings.connectionOverride.setting.cursorStyle": "cursor style",
  "settings.connectionOverride.setting.cursorBlink": "cursor blink",
  "settings.connectionOverride.setting.lineEnding": "line ending",
  "settings.connectionOverride.setting.horizontalScrolling": "horizontal scrolling",
  // The font preview's caption outside a workspace (#6525, #7894).
  "settings.fontPreview.caption":
    "Preview of terminal text with these settings. A workspace or a connection can override them.",
  "settings.save.failed": "Couldn't save settings",
  "settings.save.failed.named": "Couldn't save “{setting}”",
  // ── An agent that is reconnecting (#7346) ────────────────────────────────
  // Why a change action (delete, rename, new folder, kill, edit…) is disabled
  // on every surface of the agent: menu note, tooltip, status line, notice.
  "agent.reconnecting.changesUnavailable":
    "The agent is reconnecting. Changes are available again once it is connected.",
  // The reason line of a change the backend refused because the link was down.
  "agent.reconnecting.requestNotSent":
    "The agent is reconnecting, so this was not done. Try again once it is connected.",
  // The reason clause of a failed file operation ("Couldn't delete "a": …").
  "agent.reconnecting.fileOpReason": "the agent is reconnecting",
  "agent.reconnecting.retryHint": "Try again once the agent is connected.",
  // ── Terminal input a live session did not take (#7317, #7345) ────────────
  // The toast's description is the reason the backend or the agent gave.
  "terminal.inputNotSent.title": "Input wasn't sent",
  // ── Failure toasts that list what failed (#7197) ─────────────────────────
  // The disclosure under the description that lists each item and its reason.
  "toast.details": "Details",
  // The reason of a failure toast whose error was a JavaScript runtime error
  // ("Cannot read properties of undefined", #10070). The raw text goes behind
  // Details.
  "toast.failure.unexpected": "termiHub ran into an unexpected problem.",
  "toast.progress.stop": "Stop",
  "toast.progress.hide": "Hide",
  // ── The row under a toast stack that holds toasts out of view (#8553) ────
  "toast.more": "+{count} more",
  "toast.more.failed": "+{count} more, {failed} failed",
  "toast.more.label.one": "1 more notification — click to open Recent notifications",
  "toast.more.label.other": "{count} more notifications — click to open Recent notifications",
  // In a short window's one-toast stack (#8766) the row shows the rest in place.
  "toast.more.expand.one": "1 more notification — click to show it here",
  "toast.more.expand.other": "{count} more notifications — click to show them here",
  // "Dismiss all" on the stack's row and in the palette (#9499): loading toasts stay.
  "toast.dismissAll": "Dismiss all",
  "toast.dismissAll.label":
    "Dismiss all notifications. They stay in Recent notifications with their buttons.",
  "toast.dismissAll.announce.one": "1 notification dismissed, still in Recent notifications",
  "toast.dismissAll.announce.other":
    "{count} notifications dismissed, still in Recent notifications",
  // The names shown in the description before the rest go behind Details.
  "failureList.more": "{names} and {count} more",
  // A connection import where some connections were saved and some were not:
  // the title says what did happen, because its Show and Undo act on that.
  "import.connections.partial.title": "Imported {saved} of {total} connections into {destination}",
  "import.connections.partial.reason": "{count} couldn't be saved: {list}",
  // Its main button (#9021): import only the connections that failed, again.
  "import.connections.partial.retry": "Retry {count}",
  "import.connections.failed.title": "Couldn't import {count} connections",
  "import.connections.failed.title.one": "Couldn't import “{name}”",
  // Trusting the SSH host keys of a PuTTY or MobaXterm import (#4852, #6583).
  "import.hostKeys.trusted": "Trusted {count} SSH host keys from {source}.",
  "import.hostKeys.trusted.one": "Trusted 1 SSH host key from {source}.",
  "import.hostKeys.skipped": "Couldn't import {count} host keys",
  "import.hostKeys.skipped.one": "Couldn't import 1 host key",
  "import.hostKeys.failed": "Couldn't import the {source} host keys",
  // A transfer whose server cannot replace the remote file in one step writes
  // it in place (#7299): the Cancel control says what a cancel leaves behind.
  "transfer.cancel.inPlace.tooltip":
    "Cancel. This server can't replace the file in one step, so the remote file may be left partly written.",
  "transfer.cancel.inPlace.label": "Cancel {name} (the remote file may be left partly written)",
  // Clear finished with nothing finished stays focusable with its reason (#9404).
  "transfer.clearFinished.none": "Nothing has finished yet",
  // ... and a failed in-place upload says what it left behind (#9135).
  "transfer.failed.inPlace.note":
    "This server can't replace the file in one step, so the remote file may be left partly written. Retry to finish it.",
  // ── The conflict prompts' in-place warning (#9214, #9741) ────────────────
  // Every conflict prompt that would replace a file the server can only
  // write in place says so, in the same words as the Cancel and failed notes.
  // {verb} is the lowercase action ("upload", "copy").
  "transfer.conflict.inPlace.one":
    "This server can't replace the file in one step. If the {verb} stops, {name} is left partly written.",
  "transfer.conflict.inPlace":
    "This server can't replace files in one step. If the {verb} stops, the files it was replacing are left partly written.",
  // ─────────────────────────────────────────────────────────────────────────
  // A failed download keeps its partial for Retry (#9135); Remove discards it.
  "transfer.failed.kept.note": "{size} kept to resume. Remove discards it.",
  "transfer.failed.kept.diskFull.note":
    "Free space, then Retry, or Remove to discard the {size} kept.",
  // Removing a failed download that keeps a large partial asks first (#9200).
  "transfer.discardPartial.title": "Discard the partial download?",
  "transfer.discardPartial.remove.message":
    "{name} kept {size} to resume. Removing it discards those bytes, and Retry would start over.",
  "transfer.discardPartial.remove.confirm": "Remove and discard",
  "transfer.discardPartial.clear.message.one":
    "1 failed download kept {size} to resume. Clearing it discards those bytes, and Retry would start over.",
  "transfer.discardPartial.clear.message":
    "{count} failed downloads kept {size} to resume. Clearing them discards those bytes, and Retry would start over.",
  "transfer.discardPartial.clear.confirm": "Clear and discard",
  // Cancel all asks first when it would discard real work (#9599).
  "transfer.cancelAll.title.one": "Cancel 1 transfer?",
  "transfer.cancelAll.title": "Cancel {count} transfers?",
  "transfer.cancelAll.copied":
    "{size} already copied will be discarded, and Retry would start over.",
  "transfer.cancelAll.inPlace.one":
    "{names} may be left partly written on the server, which can't replace it in one step.",
  "transfer.cancelAll.inPlace":
    "{names} may be left partly written on the server, which can't replace them in one step.",
  "transfer.cancelAll.confirm.one": "Cancel transfer",
  "transfer.cancelAll.confirm": "Cancel transfers",
  "transfer.cancelAll.keep": "Keep transferring",
  // A row's and a folder row's own Cancel ask the same question (#9742), and
  // every Cancel confirm offers to pause instead.
  "transfer.cancel.title": "Cancel {name}?",
  "transfer.cancel.title.folder": "Cancel folder {name}?",
  "transfer.cancel.pauseInstead": "Pause instead",
  // Pause all / Resume all in the Transfers panel footer (#9599).
  "transfer.pauseAll.label": "Pause all",
  "transfer.pauseAll.tooltip": "Pause every running and queued transfer. Nothing is lost.",
  "transfer.resumeAll.label": "Resume all",
  "transfer.resumeAll.tooltip": "Resume every paused transfer",
  // Remote entries whose name is not one safe path component (#7293): a copy
  // skips them instead of writing outside the chosen folder.
  "transfer.unsafeName.skipped.title.one": "Couldn't copy “{name}”",
  "transfer.unsafeName.skipped.title": "Couldn't copy {count} items",
  "transfer.unsafeName.skipped.reason.one":
    "It was skipped because {problem}, so it could land outside the folder or under another name.",
  "transfer.unsafeName.skipped.reason":
    "They were skipped because their names could land outside the folder or under another name.",
  "transfer.unsafeName.sourceKept": "The source folder was kept.",
  "transfer.unsafeName.detail": "{path}: {problem}",
  "transfer.unsafeName.refused": "“{name}” can't be copied here because {problem}.",
  "transfer.unsafeName.problem.empty": "the name is empty",
  "transfer.unsafeName.problem.dotName": "the name is “.” or “..”",
  "transfer.unsafeName.problem.separator": "the name contains a path separator",
  "transfer.unsafeName.problem.controlCharacter": "the name contains a control character",
  "transfer.unsafeName.problem.drivePrefix": "the name starts with a drive letter",
  "transfer.unsafeName.problem.windowsInvalidCharacter":
    "the name contains a character Windows does not allow",
  "transfer.unsafeName.problem.windowsReservedName": "the name is reserved on Windows",
  "transfer.unsafeName.problem.trailingDotOrSpace": "the name ends with a dot or a space",
  "transfer.unsafeName.problem.undecodable": "the name is not valid text (UTF-8) on its system",
  "transfer.unsafeName.problem.caseCollision":
    "another item in the folder has the same name apart from case",
  // A listed name that is not valid UTF-8 (#7735): the row is marked and the
  // actions that would address it are disabled, with this explanation.
  "files.undecodableName.badge": "Name is not valid text",
  "files.undecodableName.explanation":
    "This name is not valid text (UTF-8), so termiHub shows it approximately and can't open, copy, move, rename or delete it. Rename it in a terminal first.",
  // The same name where the backend sent its raw bytes (#7824).
  "files.undecodableName.explanation.actionable":
    "This name is not valid text (UTF-8), so termiHub shows it approximately. It can't be shared or opened in another app, and its path can't be copied; rename it to valid text for that.",
  // An entry inside a folder whose name is not valid UTF-8 (#7842).
  "files.undecodableName.explanation.inFolder":
    "A folder above this item has a name that is not valid text (UTF-8), so it can't be shared or opened in another app, and its path can't be copied.",
  // The file browser's current folder is such a folder or inside one (#7852):
  // the header's actions that hand its path on as text are disabled.
  "files.undecodableName.explanation.currentFolder":
    "This folder or one above it has a name that is not valid text (UTF-8), so it can't be shared or opened in another app or a terminal, and its path can't be copied.",
  // A path typed into the path bar or Move to… that holds U+FFFD outside the
  // current raw folder's shown text (#7866): it could open the lossy twin.
  "files.typedPath.lossy":
    "This path contains “\uFFFD”, which stands for a name that isn't valid text (UTF-8), so termiHub can't tell which folder you mean. Pick the folder from the list or the breadcrumbs instead.",
  // The notes above, naming the first folder whose name is not valid UTF-8
  // and saying that renaming it re-enables the actions (#7868).
  "files.undecodableName.explanation.inFolder.named":
    "The folder “{folder}” above this item has a name that is not valid text (UTF-8), so this item can't be shared or opened in another app, and its path can't be copied. Rename “{folder}” to valid text to use these.",
  "files.undecodableName.explanation.currentFolder.self":
    "This folder's name “{folder}” is not valid text (UTF-8), so it can't be shared or opened in another app or a terminal, and its path can't be copied. Rename it to valid text to use these.",
  "files.undecodableName.explanation.currentFolder.above":
    "The folder “{folder}” above this one has a name that is not valid text (UTF-8), so this folder can't be shared or opened in another app or a terminal, and its path can't be copied. Rename “{folder}” to valid text to use these.",
  // The inline rename of such a name (#7868): it starts on a suggested valid
  // name, and the shown name, which is not the real one, is refused in place.
  "files.undecodableName.rename.hint":
    "This name is not valid text (UTF-8). Each “\uFFFD” became “_”: press Enter to use this name, or type another.",
  "files.undecodableName.rename.unchanged":
    "This is only how the name is shown, not its real name. Replace the “\uFFFD” characters to give it a valid name, or press Escape to cancel.",
  // Copying such a name onto this computer on macOS or Windows (#7868),
  // which can't hold it: the reason names this computer, and the way out is
  // Download (Save as… under a new name) or renaming it first.
  "files.undecodableName.copyHere.problem":
    "this computer can't hold a name that isn't valid text (UTF-8)",
  "files.undecodableName.copyHere.reason.one":
    "This computer can't hold a name that isn't valid text (UTF-8), so it was skipped.",
  "files.undecodableName.copyHere.reason":
    "This computer can't hold names that aren't valid text (UTF-8), so they were skipped.",
  "files.undecodableName.copyHere.next":
    "Use Download to save it here under a valid name, or rename it to valid text first.",
  "files.undecodableName.copyHere.refused":
    "“{name}” can't be copied here: this computer can't hold a name that isn't valid text (UTF-8). Use Download to save it here under a valid name, or rename it to valid text first.",
  "files.undecodableName.refused.title.one": "Can't act on “{name}”",
  "files.undecodableName.refused.title": "Can't act on {count} of the selected items",
  // A session folder larger than one listing shows only its first pages
  // (#7747). Sort, filter and the count say so, and offer the rest (#7822).
  "files.paged.loaded": "Loaded the first {count} entries. More are available.",
  "files.paged.loadedHidden":
    "Loaded the first {count} entries ({hidden} hidden). More are available.",
  "files.paged.matches.one": "1 match in the first {count} entries. More are available.",
  "files.paged.matches": "{matches} matches in the first {count} entries. More are available.",
  "files.paged.partialOrder": "Sort and filter cover only the loaded entries.",
  // The one file list's empty states (#7911): the File browser and the Transfer panes.
  "files.list.empty": "This folder is empty",
  // Every row is a hidden entry and hidden files are off (#8805): not "empty".
  "files.list.hiddenOnly": "Only hidden items here",
  "files.list.hiddenOnly.count.one": "1 hidden item",
  "files.list.hiddenOnly.count": "{count} hidden items",
  "files.list.showHidden": "Show hidden files",
  "files.list.newFile": "New file",
  "files.list.newFolder": "New folder",
  "files.list.upload": "Upload files…",
  "files.list.paste": "Paste",
  "files.paged.noMatch.title": "No files match in the first {count} entries",
  "files.paged.noMatch.description": "The rest of this folder isn't loaded yet.",
  "files.paged.loadMore": "Load more",
  "files.paged.loading": "Loading…",
  "files.paged.retry": "Retry",
  // A folder copy never follows a symbolic link to a folder (#7723): it
  // recreates the link where the destination can hold one, else skips it.
  "transfer.linkedFolder.skipped.title.one": "Didn't copy the linked folder “{name}”",
  "transfer.linkedFolder.skipped.title": "Didn't copy {count} linked folders",
  "transfer.linkedFolder.skipped.reason":
    "A link to a folder is never followed, so a copy stays inside the folder you chose. These links couldn't be recreated at the destination, so they were skipped.",
  "transfer.folderWalk.tooDeep":
    "The copy stopped at “{path}”: it is nested deeper than {max} folders. A folder that contains itself through a link can cause this.",
  "transfer.folderWalk.tooMany": "The copy stopped: the folder holds more than {max} items.",
  "transfer.folderWalk.progress": "Copying a large folder: {count} items found so far…",
  // ── Deleting a saved item (#7909): one wording for every list ──────────
  // The confirmation names the item in curly quotes, says what goes with it
  // and whether it can be undone; the Undo toast names what went.
  "delete.title": "Delete {noun} “{name}”?",
  "delete.title.many": "Delete {count} {nouns}?",
  "delete.undoable": "You can undo it right after.",
  "delete.permanent": "This cannot be undone.",
  // A file delete that skips the Trash (#8802): on this computer it says the
  // Trash is skipped; on a remote host that the host has no Trash.
  "delete.file.permanent.local": "It skips the {trash}, so this cannot be undone.",
  "delete.file.permanent.local.many": "They skip the {trash}, so this cannot be undone.",
  "delete.file.permanent.remote": "{host} has no Trash, so this cannot be undone.",
  "delete.done": "Deleted {noun} “{name}”",
  "delete.done.many": "Deleted {count} {nouns}",
  "delete.count.many": "{count} {nouns}",
  "delete.failed": "Couldn't delete {noun} “{name}”",
  "delete.already": "“{name}” was already deleted",
  "delete.failed.many": "Couldn't delete {count} {nouns}",
  "delete.already.many": "The {count} {nouns} were already deleted",
  "delete.noun.connection": "connection",
  "delete.nouns.connection": "connections",
  "delete.noun.folder": "folder",
  "delete.nouns.folder": "folders",
  "delete.noun.automation": "automation",
  "delete.nouns.automation": "automations",
  "delete.noun.schedule": "schedule",
  "delete.nouns.schedule": "schedules",
  "delete.noun.workspace": "workspace",
  "delete.nouns.workspace": "workspaces",
  "delete.noun.tunnel": "tunnel",
  "delete.nouns.tunnel": "tunnels",
  "delete.noun.fileServer": "file server",
  "delete.nouns.fileServer": "file servers",
  "delete.noun.monitor": "monitor",
  "delete.nouns.monitor": "monitors",
  "delete.noun.wolDevice": "device",
  "delete.nouns.wolDevice": "devices",
  "delete.noun.theme": "theme",
  "delete.nouns.theme": "themes",
  "delete.noun.credential": "shared credential",
  "delete.nouns.credential": "shared credentials",
  "delete.noun.agent": "agent",
  "delete.nouns.agent": "agents",
  // Removing a history entry needs no confirmation (#5859); it offers Undo.
  "delete.done.historyEntry": "Removed “{name}” from history",
  "delete.failed.historyEntry": "Couldn't remove “{name}” from history",
  "delete.already.historyEntry": "“{name}” was already removed from history",
  // One row menu for every saved-item list (#7908): the same action has the
  // same words in every list, and its "…" button the same name.
  "rowMenu.edit": "Edit…",
  "rowMenu.rename": "Rename",
  "rowMenu.duplicate": "Duplicate",
  "rowMenu.delete": "Delete…",
  "rowMenu.deleteFolder": "Delete folder…",
  "rowMenu.removeFromHistory": "Remove from history",
  "rowMenu.uninstall": "Uninstall…",
  "rowMenu.showInHistory": "Show in History",
  "rowMenu.moveUp": "Move up",
  "rowMenu.moveDown": "Move down",
  "rowMenu.more": "More actions for {name}",
  "rowMenu.moreTooltip": "More actions",
  "rowMenu.renameLabel": "Rename {name}",
} as const;

/** A stable id naming one catalog message. */
export type MessageId = keyof typeof en;

/** Supported UI locales. */
export type Locale = "en";

const CATALOGS: Record<Locale, Record<MessageId, string>> = { en };

/** Resolve a message id to its text in `locale` (English by default). */
export function t(id: MessageId, locale: Locale = "en"): string {
  return CATALOGS[locale][id];
}

/**
 * Resolve a message id and substitute its `{name}` placeholders from `params`.
 * Unknown placeholders are left as-is so a missing parameter is visible.
 */
export function tf(
  id: MessageId,
  params: Record<string, string | number>,
  locale: Locale = "en"
): string {
  return t(id, locale).replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
  );
}
