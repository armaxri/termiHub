### Fixed

- File editor: splitting a panel, collapsing a split, moving a tab to another panel or tab group,
  and maximizing no longer reload the file from disk and drop unsaved edits (#9227). The tab keeps
  its text, its undo history and its unsaved mark, so closing it still asks first. A maximized
  editor shows the unsaved text, and its edits and saves stay after Restore. The connection,
  tunnel, file-server and workspace editors keep their unsaved form values the same way.
