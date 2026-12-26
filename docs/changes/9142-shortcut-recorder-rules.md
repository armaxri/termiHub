### Fixed

- Keyboard shortcuts: the shortcut recorder in Settings ▸ Keyboard now refuses a key without
  Ctrl, Alt or Cmd (a plain letter, digit, Space or Enter) for actions that fire while you type,
  and says why; such a shortcut used to fire in every text field and terminal (#9142). Actions
  that fire only in their own view, such as Delete in the file browser, still accept a plain key.
- Keyboard shortcuts: a key an automation's hotkey already uses is now reported as taken, with
  Show (opens the automation) and Reassign (clears the automation's hotkey, with Undo). The
  recorder and the automation hotkey field share one rule set and one conflict message.
- Keyboard shortcuts: Import shortcuts skips an entry with a key without Ctrl, Alt or Cmd on such
  an action and names the reason in the preview.
