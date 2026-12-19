### Changed

- Sidebar rows: a row's mark is always one word or one icon. Services now show
  "Waiting", "Unlinked" (its SSH connection was deleted) and "Offline" (its
  agent is not connected) instead of "Waiting for agent", "Needs a connection"
  and a small unplug icon; the full sentence is the mark's tooltip. A monitor
  whose agent is gone shows the same "Offline" (#8146).
- Schedules: hovering a schedule shows a Switch off (or Switch on) icon button,
  like a monitor's Pause, instead of an on/off switch. The row menu still has
  Switch off and Switch on, and the schedule editor keeps its switch (#8146).
