### Changed

- File transfers: the long transfer toasts now use the shared progress toast with **Hide** (#9518):
  uploads to a remote desktop, copies and downloads on connections without a Transfers row, the
  "items found so far" count while a large folder is walked, preparing files to drag out, and
  finishing an interrupted folder paste. A remote-desktop upload and preparing SFTP/FTP files to
  drag out also get **Stop**, which cancels the downloads or uploads still running; the upload
  summary then says how many were stopped.
