### Fixed

- Open connections: a host monitor row now says its real state, in the status
  bar's words: Connecting, Waiting, Reconnecting, Stale, Unavailable, Offline
  or Failed, with why on the line under it. Before, a monitor that was still
  connecting, reconnecting or failing showed a green "connected" chip.
- Open connections: a monitor that failed to start is listed with its reason
  and Retry, as in the status bar.
- Open connections: a monitor row offers Retry, Pause and the refresh menu in
  the same states as the host menu. The refresh menu marks the Settings ▸
  Monitoring default instead of a fixed 2 s.
- Open connections: monitor rows stop with a secondary "Stop" and show the
  host stats icon, not a red "Kill" and a stop glyph.
- Open connections: an HTTP monitor row shows the monitor's name, says why a
  down one fails ("HTTP 503, expected 200"), and has an Open action.
- Open connections: when changing where a monitor runs fails, the monitor is
  opened again where it ran, or the toast says plainly that monitoring
  stopped. Before, the selector showed the old place while monitoring was off.
