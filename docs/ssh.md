# SSH Configuration

## Authentication Methods

Pick the **Method** in the connection editor's Authentication group:

- **SSH key** (default) — Provide a path to your private key file. Recommended for frequent connections. termiHub asks for the key's passphrase when the key is encrypted.
- **Password** — termiHub asks for the password when you connect. With **Save credentials** on, the password is kept in the credential store (OS keychain or master-password vault) and used for later connects. Passwords are never stored in the configuration file.
- **SSH agent** — Use the keys loaded in your local SSH agent (`ssh-agent` via `SSH_AUTH_SOCK`, or the OpenSSH Authentication Agent on Windows).
- **Keyboard-interactive (OTP / 2FA)** — Answer the server's prompts (one-time codes, 2FA, PAM) in a dialog. termiHub also shows these prompts when a server asks for a second factor after key, agent or password authentication, or offers keyboard-interactive after refusing a password.

**SSH Agent Forwarding** — Turn on **Forward SSH agent** to make your local agent's keys available on the target (and through the jump-host chain), so onward SSH from that host works without copying private keys. It is off by default.

## Setting Up SSH Keys

Generate a key pair if you don't have one:

```bash
ssh-keygen -t ed25519 -C "your_email@example.com"
```

This creates `~/.ssh/id_ed25519` (private) and `~/.ssh/id_ed25519.pub` (public). You can also use RSA: `ssh-keygen -t rsa -b 4096`.

Install the public key on the server:

```bash
ssh-copy-id -i ~/.ssh/id_ed25519.pub user@hostname
```

In termiHub, set **Method** to **SSH key** and **Key path** to `~/.ssh/id_ed25519`.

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

X11 forwarding lets you run graphical applications on a remote server and display them locally. Turn it on in the SSH connection editor's Advanced group (**X11 forwarding** toggle, on by default for new connections).

**Platform requirements:**

- **macOS** — Install [XQuartz](https://www.xquartz.org/) (`brew install --cask xquartz`), then log out and back in
- **Linux** — Install `xauth` (`sudo apt install xauth` on Ubuntu/Debian)
- **Windows** — Install [VcXsrv](https://sourceforge.net/projects/vcxsrv/); on first use termiHub can install it for you via winget (`marha.VcXsrv`) after a consent prompt, then manages the local X server automatically (forwarding over `127.0.0.1:6000`)

The SSH server must also have `X11Forwarding yes` in `/etc/ssh/sshd_config` and `xauth` installed.

## SFTP File Browser

When you click on an SSH terminal tab, the sidebar file browser auto-connects via SFTP. You can browse, upload, download, create, rename, and delete remote files. Edit remote files in the built-in Monaco editor — changes are saved back via SFTP.

## SSH Connection Settings

| Field                      | Description                                                                                 | Default |
| -------------------------- | ------------------------------------------------------------------------------------------- | ------- |
| Host                       | Server hostname or IP address                                                               | —       |
| Port                       | SSH port                                                                                    | 22      |
| Username                   | Remote username                                                                             | —       |
| Method                     | SSH key, Password, SSH agent, or Keyboard-interactive (OTP / 2FA)                           | SSH key |
| Key path                   | Path to private key (when using key auth)                                                   | —       |
| Save credentials           | Keep the password or key passphrase in the credential store                                 | Off     |
| X11 forwarding             | Forward remote GUI apps to local display                                                    | On      |
| Command marks (shell hook) | Type a small hook into the remote shell for command marks (OSC 133)                         | Off     |
| Forward SSH agent          | Make your local SSH agent's keys available on the target                                    | Off     |
| Initial command            | Command run once after the first connect (e.g. `tmux attach`); not re-run on auto-reconnect | —       |
| On-reconnect command       | Command run once after an automatic reconnect                                               | —       |
| Proxy type                 | Connect through a `socks5`, `socks4` (SOCKS4a for host names) or `http` (`CONNECT`) proxy   | None    |
| Proxy host / port          | Proxy address; an empty port means 1080 for SOCKS, 8080 for HTTP                            | —       |
| Proxy user / password      | Proxy credentials (SOCKS5 and HTTP; SOCKS4 sends only the user); password kept in the vault | —       |

With a proxy set, the host key is still checked against the SSH host, not the proxy. With jump hosts, only the connection to the first jump host goes through the proxy.

## SSH Troubleshooting

- **"Connection refused"** — Verify the SSH server is running (`systemctl status sshd`), check the port, test with `ssh -p 22 user@host`
- **"Authentication failed"** — Verify credentials; for key auth, ensure the public key is in `~/.ssh/authorized_keys` and the private key has `600` permissions
- **"Host key verification failed"** — Connect once with `ssh user@hostname` and accept the key
- **X11 not working** — Ensure the local X server is installed (XQuartz on macOS, `xauth` on Linux, VcXsrv on Windows) and the SSH server has `X11Forwarding yes`
- **SFTP fails** — Ensure `Subsystem sftp` is configured in `/etc/ssh/sshd_config`
