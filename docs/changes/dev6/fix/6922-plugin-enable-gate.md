### Fixed

- Plugins: a just-installed native plugin no longer shows a red "Error" with
  a raw backend sentence and a Retry that always fails. It reads "Not running",
  says native plugins are switched off or it is not trusted yet, and offers a
  button that opens that switch or its trust row in Settings ▸ Plugins. A
  JavaScript plugin no longer shows "Enabled" while frontend plugins are off.
  The install dialog says what else a plugin needs before it runs (#6922).
