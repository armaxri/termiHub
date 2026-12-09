### Changed

- Workspaces and "Restore last session": a restart now brings back remote
  desktop, file browser, saved-file editor, network tool and file transfer
  tabs, not only terminals. A remote desktop or file browser tab comes back
  disconnected and connects when you first show it. Tab colors, the tab shown
  in each panel, the focused panel, the shown tab group and each window's
  size, position and maximized state come back too; a window saved on a
  screen that is no longer connected opens on one that is. Tabs that cannot
  come back, such as an unsaved editor buffer, are named in a notice. Older
  workspace files load unchanged. No password, file content or unsaved text
  is written to the workspace (#7057).
