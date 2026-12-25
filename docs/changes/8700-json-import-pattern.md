### Changed

- Import connections (JSON) now works like the other importers. Its preview
  says how many connections are new and names the ones already here, which
  are skipped. A file that is not a connections export gets a plain message
  with Cancel and **Choose another file…**; a backup or an older password
  export offers **Restore backup…** or **Restore passwords…** instead. The
  import closes the dialog and shows the shared result toast with **Show**
  and **Undo** (#8700).
