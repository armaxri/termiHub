### Changed

- Plugins: one word and one verb for on and off, as for schedules. A plugin's row, tooltip and
  detail pill say **On** or **Off** (not "Enabled"/"Disabled"), its menu and detail buttons say
  **Switch on** / **Switch off** with the schedule's power icons, and the status bar's plugin
  tooltip counts how many are on. An Off plugin shows **Switch on** on hover, focus and
  selection, like every other row's one action. A plugin switched off after it crashed now reads
  **Crashed** in the warning colour ("Switched off after 3 crashes" in its tooltip), apart from
  one you switched off (#8176).
