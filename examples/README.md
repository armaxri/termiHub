# termiHub Examples

Small, self-contained examples you can copy or run against a source checkout.

## Plugins

Minimal plugins, one per plugin kind. Each folder has a README with build and install steps; see
[docs/plugin-authoring.md](../docs/plugin-authoring.md) for the full guide.

| Example                                                           | Kind                         |
| ----------------------------------------------------------------- | ---------------------------- |
| [`plugins/solarized-night-theme`](plugins/solarized-night-theme/) | JSON-only theme              |
| [`plugins/clock-widget`](plugins/clock-widget/)                   | JavaScript status-bar widget |
| [`plugins/log-highlighter`](plugins/log-highlighter/)             | JavaScript protocol parser   |
| [`plugins/echo-backend`](plugins/echo-backend/)                   | Native terminal backend      |

## Virtual serial loopback

[`serial/`](serial/) creates a linked pair of virtual serial ports with `socat` and runs an echo
server on one end, so you can test serial connections without hardware. See
[serial/README.md](serial/README.md).

## Test servers

For SSH, Telnet, SFTP, VNC, RDP and other test targets, use the Docker fixtures in
[`tests/docker/`](../tests/docker/README.md). Launch the app with `./scripts/dev.sh`.
