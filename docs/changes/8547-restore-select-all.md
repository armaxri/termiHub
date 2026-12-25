### Changed

- Restore after restart: the **Reopen your last tabs?** prompt and the **Restored, switched off**
  dialog now have the same select-all box with a count ("6 of 7 tabs selected") as the export
  picker, so one click ticks or clears every row (#8547).
- Restore after restart: the reopen prompt's opt-out is now **Don't ask again**, with a line
  under it that says what it stores. Reopen reopens all tabs at every start, not only the ticked
  ones; Start fresh never reopens them (#8547).
