### Changed

- File transfers: a failed download, upload, copy, paste or editor "Save a copy" now reads
  "Couldn't download “report.pdf”" with the reason underneath, instead of the whole error in
  the title. A failed queued transfer offers **Retry**, which re-queues it; a failed download,
  upload or copy of one file offers **Retry** too (#7098).
- The same form for a failed agent setup, a refused plugin trust, an unavailable jump host, a
  connection whose plugin is missing and a refused folder move (#7098).
