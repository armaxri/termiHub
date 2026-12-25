### Added

- Terminal: a session transcript can be found from termiHub (#8816). Starting a log names the
  file with **Show in folder**; stopping it names the saved transcript with **Open** and
  **Show in folder**; **Settings → Terminal → Session transcripts** has **Open transcripts
  folder**. An automatic per-connection log shows the chip and tab mark like a manual one.

<!-- system-test-gap: #8823 session logging writes a file; the real-app bridge test is tracked there -->

### Fixed

- Terminal: a logging terminal is marked on its tab while another tab is shown, with the same
  mark and behaviour as recording, and **Stop logging output** in the tab's context menu (#8817).
- Terminal: a transcript that can no longer be written (disk full, file deleted) is reported
  within a couple of seconds, not only on the next tab switch, and the chip shows the failure
  (#8817).
- Terminal: the logging chip reads **Stop logging**, like the recording chip, instead of a
  state label that stopped logging on click (#8817).
