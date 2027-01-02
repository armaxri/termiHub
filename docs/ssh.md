# SSH Configuration

## Authentication Methods

Pick the **Method** in the connection editor's Authentication group:

- **SSH key** (default) — A private key file on this computer; the usual choice. Leave **Key path** blank to sign in the way `ssh` does without `-i`: termiHub tries `~/.ssh/id_rsa`, `~/.ssh/id_ecdsa` and `~/.ssh/id_ed25519` in that order (OpenSSH's order), skips the ones that do not exist, and offers each to the server until one is accepted. A default key protected by a passphrase is skipped rather than prompted for, unless a passphrase is configured; choose it in **Key path** to be asked for its passphrase. Security-key (`_sk`) identities are not tried, because they sign on the hardware token. A blank Key path on a jump host hop works the same way. The editor checks the file as you pick it and says which kind of private key it is (a public key or an unknown format is flagged). When the key is encrypted, termiHub asks for its passphrase when you connect. Tick **Save passphrase** ("Saved once the connection succeeds.") so reconnects and later connects do not ask again; the passphrase is never written to the configuration file. If a saved passphrase stops working, the prompt appears again with **Replace saved passphrase** ("Replaced once this passphrase connects.").
- **Password** — The account password; the server must allow password login. termiHub asks for the password when you connect. With **Save credentials** on, or **Save password** ticked in the prompt, the password is saved (in the OS Keychain or encrypted with your master password) and used for later connects. After a saved password is rejected, the prompt offers **Replace saved password** instead. The terminal's **Update credentials** form uses the same boxes. Passwords are never stored in the configuration file.
- **SSH agent** — Keys already loaded in your running ssh-agent (`ssh-add`). termiHub uses the keys loaded in your local SSH agent (`ssh-agent` via `SSH_AUTH_SOCK`, or the OpenSSH Authentication Agent on Windows). While this method is picked, **Set up SSH agent** under **Method** opens a terminal that starts your SSH agent and adds your keys (`ssh-add`).
- **Keyboard-interactive (OTP / 2FA)** — The server asks questions, such as a one-time code. Answer the server's prompts (one-time codes, 2FA, PAM) in a dialog. The dialog names the connection and how many more prompts are waiting, and quotes the server's own text under **The server says:**, so it never reads as termiHub asking. When the server asks the same question again, the dialog says the last answer was not accepted; when it asks a new one, it shows the step. Enter moves to the next empty field and submits once the remaining fields are filled. termiHub also shows these prompts when a server asks for a second factor after key, agent or password authentication, or offers keyboard-interactive after refusing a password.

**SSH Agent Forwarding** — Turn on **Forward SSH agent** to make your local agent's keys available on the target (and through the jump-host chain), so onward SSH from that host works without copying private keys. It is off by default.

## Jump Hosts

Reach a server behind one or more bastion hosts (like OpenSSH's `ProxyJump`). In the SSH connection editor, turn on **Connect through a jump host**. **Fill chain from ~/.ssh/config…** then replaces the chain with the `ProxyJump` hops of one host from your OpenSSH config. Each hop takes its settings from one of two sources:

- **Saved connection** — pick another saved SSH connection (listed by folder path). Its host, user, authentication and saved credentials are used for that hop.
- **Inline configuration** — enter host, port, username and authentication for a one-off gateway that is not worth saving on its own.

Each hop also has an optional connect timeout; empty uses the default SSH connect timeout. **Add another hop** builds a chain: hops run from the outermost (connected first) to the innermost (closest to the target), and the **Connection path** line shows the whole route, for example `You → edge-gateway → internal-bastion → target`. The arrow buttons in a hop's card (or Ctrl+Shift+↑/↓, ⌘⇧↑/↓ on macOS, while a button in the card has focus) move it up or down the route. **Remove** takes a hop out at once and offers **Undo**, which puts it back with every field. A missing or deleted saved connection, a circular reference, or an inline hop without host or username blocks **Save** with a message naming the hop. More than five hops shows a latency warning.

In the Connections sidebar, a connection that uses jump hosts carries a hop icon; hover it to see the route. Its right-click menu adds **Open jump host terminal** (a shell on the gateway, useful to debug the route) and **Show connection path**. The status bar shows the jump host of the active session. Deleting a connection that other connections use as a jump host, or that SSH tunnels go through, always asks first: the question names those connections and tunnels, and says when a running tunnel will stop. SSH tunnels, the file browser and agent forwarding all work through the chain.

## Setting Up SSH Keys

The SSH connection editor does both steps for you. Under **Key path**:

- **Generate new key…** writes a new Ed25519 key pair (OpenSSH format, with an optional passphrase), fills in **Key path** and shows the public key with **Copy public key**. It never overwrites an existing file.
- **Install on server…** asks for the server password once, signs in and adds the public key to `~/.ssh/authorized_keys` there, like `ssh-copy-id`. The password is used only for this install and never saved. If the connection still signs in with a password, it offers to switch it to the key.
- **Copy public key** copies the public key line, for GitHub or a cloud console.

When a server refuses the key, the terminal's **Key not accepted** screen offers **Copy public key** and **Install on server…** too.

To do the same by hand, generate a key pair:

```bash
ssh-keygen -t ed25519 -C "your_email@example.com"
```

This creates `~/.ssh/id_ed25519` (private) and `~/.ssh/id_ed25519.pub` (public). You can also use RSA: `ssh-keygen -t rsa -b 4096`.

Install the public key on the server:

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub user@hostname
```

In termiHub, set **Method** to **SSH key** and set **Key path** to the key you want. Left blank, it tries the default keys as described under [Authentication Methods](#authentication-methods).

## Platform-Specific Key Setup

**macOS** — Add your key to the SSH agent and Keychain:

```bash
ssh-add --apple-use-keychain ~/.ssh/id_ed25519
```

**Linux** — Start the SSH agent and add your key:

```bash
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519
```

Ensure correct permissions: `chmod 700 ~/.ssh && chmod 600 ~/.ssh/id_ed25519`

**Windows** — Enable the OpenSSH Authentication Agent service in Services (`services.msc`), set it to Automatic, then:

```powershell
ssh-add $env:USERPROFILE\.ssh\id_ed25519
```

## X11 Forwarding

X11 forwarding lets you run graphical applications on a remote server and display them locally. Turn it on in the SSH connection editor's Advanced group (**X11 forwarding** toggle). It is off by default, because it lets the remote host open windows on your local X server and read what you type into them; **Settings → Connection defaults → X11 forwarding by default** turns it on for new connections.

**Platform requirements:**

- **macOS** — Install [XQuartz](https://www.xquartz.org/) (`brew install --cask xquartz`), then log out and back in
- **Linux** — Install `xauth` (`sudo apt install xauth` on Ubuntu/Debian)
- **Windows** — Install [VcXsrv](https://sourceforge.net/projects/vcxsrv/); on first use termiHub can install it for you via winget (`marha.VcXsrv`) after a consent prompt, then manages the local X server automatically (forwarding over `127.0.0.1:6000`)

The SSH server must also have `X11Forwarding yes` in `/etc/ssh/sshd_config` and `xauth` installed.

**When the server refuses X11 forwarding.** With `X11Forwarding no` (the OpenSSH default), or a server that does not answer the request, the session runs without X11. termiHub says so in the terminal and on the session's X11 chip in **Open connections**. If you cannot change the server, the connection's **X11 fallback when the server refuses** option (Advanced group, off by default) forwards X11 anyway: termiHub opens a display port on the server's localhost and types `DISPLAY` and a one-off cookie into the shell. Use it only for a server you trust:

- It overrides the server administrator's `X11Forwarding no`.
- Every other user on the server can connect to that port. termiHub lets through only connections that present the session's one-off cookie, but anyone who can read your shell or its history on the server can use that cookie while the session is open.
- Your real X11 cookie never leaves this computer. On a Windows server, which has no `xauth`, termiHub writes the one-off cookie into a file of its own in your profile folder over SFTP, points `XAUTHORITY` at it, and removes the file when the session ends.

**Local X server setup.** termiHub never ships an X server. When an X11 connection opens and no local X server is reachable, termiHub explains what is missing and installs nothing until you choose **Enable**:

- **Windows** — termiHub installs VcXsrv with winget (one time), then starts and stops it as needed. Without winget, the dialog points you to App Installer in the Microsoft Store, with a manual VcXsrv download as fallback.
- **macOS** — termiHub installs XQuartz with `brew install --cask xquartz` (macOS asks for your password). Without Homebrew, it opens a terminal tab with the official Homebrew installer, then retries; you can also download XQuartz from xquartz.org.
- **Linux** — termiHub uses the X server of your desktop session (Xorg or XWayland). When forwarding cannot reach one, it says why: a Wayland session without XWayland, no display at all, or a Flatpak or Snap sandbox that hides the X socket.

An X server that is already running is reused rather than started twice, and every X11 session shares the same one. A running X server is listed in the **Open connections** panel, where you can stop it. **Settings → Advanced → X server** holds two switches: **Provide X server automatically** (on by default on Windows) and **Stop X server when idle**, which stops the X server termiHub started once no connection uses it (on by default).

## SFTP File Browser

When you click on an SSH terminal tab, the sidebar file browser auto-connects via SFTP. You can browse, upload, download, create, rename, and delete remote files. Edit remote files in the built-in Monaco editor — changes are saved back via SFTP.

### Read-only files and saving with sudo

When you open a remote file you cannot write to, the editor says so before you edit: a **Read-only** badge in the toolbar (its tooltip shows the permissions, for example `-rw-r--r--`) and a banner that names the way to save your changes: **Save with sudo…** or **Save a copy…**.

- **When the server lets you run commands**, the toolbar's **Save** becomes **Save with sudo…**, which saves through `sudo`. The **Save with sudo** dialog names the host, user and file it writes, and asks for the sudo password; a wrong password can be retried up to three times. **Remember for this session** keeps the password in memory for this tab; **Save password** saves it once the file is saved, as the connect password prompt does: locked saved passwords ask to be unlocked first, and with saving off the dialog offers **Turn on saving…** (a saved one appears in **Settings → Passwords** as a **Sudo password**). While elevated, a **sudo** badge stays in the toolbar and every save is written with root privileges. If an elevated save fails, your changes are kept and you can retry.
- **When the server allows only SFTP** (no shell, such as an `internal-sftp` account), there is no sudo path: **Save** stays disabled, and the banner points to **Save a copy…**, which writes your edited text to a writable remote path or to this computer.

## SSH Tunnels

A tunnel forwards a port through a saved SSH connection, including its jump hosts and proxy. Create one from **Services** in the Activity Bar, from a connection's right-click **New tunnel…**, or from the **SSH tunnels** section of the SSH connection editor. A tunnel needs a saved connection: for a new connection that section offers **Save and add tunnel**, which saves the connection, keeps its editor open, and opens the tunnel editor with it chosen. There are three kinds:

- **Local** (`ssh -L`) — a port on this computer reaches something on the server's side, such as a database at `localhost:5432` that only the server can reach.
- **Remote** (`ssh -R`) — a port on the SSH server reaches something on this computer.
- **Dynamic** (`ssh -D`) — a SOCKS proxy on this computer (SOCKS5, SOCKS4 and SOCKS4a) sends each connection on through the server.

A tunnel's port is reachable only from the machine it opens on; **Let others reach it** opens it to other hosts. Under **Start**, a tunnel can start when termiHub starts, start when a session to its SSH connection opens (it keeps running after that session closes), and reconnect when the connection drops. Tunnels through the same SSH connection share one SSH session. Each tunnel's **Activity** shows its traffic and, when it fails, why and what to do next (for example, a local port that is already in use).

## Host Keys

termiHub checks every SSH server's host key itself, including jump hosts and the SSH hops of tunnels and file browsing. A key already recorded in your `~/.ssh/known_hosts` or in the system-wide `ssh_known_hosts` (`/etc/ssh/ssh_known_hosts`, or `%ProgramData%\ssh\ssh_known_hosts` on Windows) is trusted. termiHub reads both files; it changes only your own `~/.ssh/known_hosts`, and only to replace a stale key after you confirm it (see below). It honours hashed host names, `*`/`?` wildcards and `!` negations, skips lines it cannot read, and offers the server the key types already recorded for it first, as `ssh` does. A key marked `@revoked` there is refused without a prompt, and a host recorded only with keys of another type is treated as a changed key, not a new one: **Host key changed** then says that keys of a different type are already known and names the recorded and the presented key type. Host certificates (`@cert-authority`) are not verified yet: for a host such a line covers, termiHub checks the server's plain host key, and **Unknown host key** says that your `known_hosts` trusts a certificate authority for the host, so compare the fingerprint with the one your administrator reports. For any other server, the first connect opens **Unknown host key** with the key's fingerprint: **Accept for host** remembers it, **Accept once** trusts it for this connect only, and **Reject** cancels the connect. To check the fingerprint, open **How do I check?** under it: it shows the command to run on the server for the presented key type, ready to copy, for example `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` (`_rsa_` or `_ecdsa_` for those keys). The `SHA256:` fingerprint it prints must match the one in the dialog exactly. **Host key changed** offers the same help for the new key. If a server later presents a different key, **Host key changed** shows the old and the new fingerprint and warns of a possible man-in-the-middle attack. It also opens when `~/.ssh/known_hosts` records a different key than one termiHub remembers, and then names both; termiHub never connects silently past a changed `known_hosts` entry. When the old key comes from `known_hosts`, which termiHub checks first, remembering the new key only in termiHub would not stop the dialog, so its button reads **Replace trusted key…** and first asks you to confirm, naming the host (and port), the old key(s) it replaces, the new key and the file. **Replace key in known_hosts** then writes the new key in place of only those keys for that exact host name — plain or hashed (the hashed name is kept) — saves the file as it was to `known_hosts.old` (as `ssh-keygen -R` does), replaces it in one step with its permissions kept, and trusts the new key. Every other line stays as it is, including comments and `@cert-authority` lines; on a line that lists several hosts, the other hosts keep the old key and this host gets a line of its own with the new key. A line that covers the host through a wildcard pattern is never changed (the confirmation names its line number). termiHub never changes an `@revoked` line: when one covers the host, the confirmation names its line and replaces nothing, so edit the file yourself if the new key is right. If the file cannot be read or written, the confirmation says why, nothing is changed, and it shows the command that removes the old entry, ready to copy: `ssh-keygen -R host`, or `ssh-keygen -R '[host]:port'` for a port other than 22. An entry in the system-wide file needs `ssh-keygen -R host -f /etc/ssh/ssh_known_hosts` with administrator rights; termiHub never changes that file. Several connects to the same new server ask one at a time, so only one key is ever remembered for it. **Settings → Trusted hosts → Remembered SSH host keys** lists the keys you accepted, each with its key type, the date you trusted it and the same small block pattern the dialog drew beside its fingerprint, with a copy button, and lets you forget one key or a whole host. Forgetting shows a toast with **Undo**, which puts the key back with its original date. Forgetting changes only termiHub's own list, never `known_hosts`, and only makes the next connect ask again: it does not block the key. To refuse a key, mark it `@revoked` in `~/.ssh/known_hosts`. **Remembered RDP certificates** on the same page works the same way for RDP. RDP certificates are remembered per host and port: a server on the default port 3389 is listed by its host name alone, any other port as `host:port`, exactly as the certificate dialog names it, and a certificate trusted on one port is asked about again on another port of the same host.

## SSH Connection Settings

| Field                      | Description                                                                                 | Default |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------- |
| Host                       | Server hostname or IP address                                                               | —       |
| Port                       | SSH port                                                                                    | 22      |
| Username                   | Remote username                                                                             | —       |
| Method                     | SSH key, Password, SSH agent, or Keyboard-interactive (OTP / 2FA)                           | SSH key |
| Key path                   | Path to private key (when using key auth); blank tries the default keys in `~/.ssh`         | —       |
| Save credentials           | Save the password or key passphrase                                                         | Off     |
| X11 forwarding             | Forward remote GUI apps to local display                                                    | Off     |
| X11 fallback               | Forward X11 through a port on the server when the server refuses X11 forwarding             | Off     |
| Command marks (shell hook) | Type a small hook into the remote shell for command marks (OSC 133)                         | Off     |
| Forward SSH agent          | Make your local SSH agent's keys available on the target                                    | Off     |
| Initial command            | Command run once after the first connect (e.g. `tmux attach`); not re-run on auto-reconnect | —       |
| On-reconnect command       | Command run once after an automatic reconnect                                               | —       |
| Proxy type                 | Connect through a `socks5`, `socks4` (SOCKS4a for host names) or `http` (`CONNECT`) proxy   | None    |
| Proxy host / port          | Proxy address; an empty port means 1080 for SOCKS, 8080 for HTTP                            | —       |
| Proxy user / password      | Proxy credentials (SOCKS5 and HTTP; SOCKS4 sends only the user); password saved             | —       |

With a proxy set, the host key is still checked against the SSH host, not the proxy. With jump hosts, only the connection to the first jump host goes through the proxy.

## SSH Troubleshooting

- **"Connection refused"** — Verify the SSH server is running (`systemctl status sshd`), check the port, test with `ssh -p 22 user@host`
- **"Sign-in rejected"** — Verify the user name and password, then choose **Update credentials** to enter new ones
- **"Key not accepted"** — The passphrase was right, but the server did not accept the key. termiHub does not ask for the passphrase again. Ensure the public key is in `~/.ssh/authorized_keys` on the server (**Copy public key** copies its line) and the private key has `600` permissions, or choose **Edit connection** to pick another key
- **"Wrong passphrase"** — The passphrase does not unlock the private key; nothing was sent to the server. Choose **Update credentials** and enter the key's passphrase again. A saved passphrase is kept until a new one connects
- **"This server doesn't accept password sign-in"** (or **key sign-in**) — The server does not offer the connection's sign-in method at all, so no password or passphrase can work, and termiHub does not ask for one again. The screen lists what the server accepts, for example "It accepts: public key". Choose **Edit connection** to change the authentication method
- **"Host key changed"** — termiHub found a different key than the one you trusted for this server. Do not accept it until the server administrator confirms the new fingerprint; then choose **Replace trusted key**, or remove the old entry under **Settings → Trusted hosts → Remembered SSH host keys** and reconnect. If the old key is in `~/.ssh/known_hosts`, **Replace trusted key…** asks before it rewrites that entry; if termiHub cannot change the file, run the `ssh-keygen -R` command the confirmation shows and reconnect.
- **X11 not working** — Ensure the local X server is installed (XQuartz on macOS, `xauth` on Linux, VcXsrv on Windows) and the SSH server has `X11Forwarding yes`
- **SFTP fails** — Ensure `Subsystem sftp` is configured in `/etc/ssh/sshd_config`
