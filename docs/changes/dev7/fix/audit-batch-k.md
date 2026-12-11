### Fixed

- Windows: when termiHub crashes or is ended from Task Manager, the X server
  it started (`vcxsrv.exe`) and programs started by a "run local process"
  automation step no longer stay behind; Windows ends them with termiHub
  (#7335).
- Windows: cancelling a "run local process" step, or its timeout, now also
  ends the programs that step's program started itself, as on macOS and
  Linux (#7335).
