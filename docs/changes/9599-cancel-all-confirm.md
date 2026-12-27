### Added

- Transfers: the Transfers panel footer has **Pause all** and **Resume all** (#9599). Pause all
  pauses every running and queued transfer; Resume all continues every paused one. Nothing is
  lost.

<!-- system-test-gap: #9604 real-app coverage of Pause all, Resume all and the Cancel all confirm is filed; vitest pins the behaviour -->

### Changed

- Transfers: **Cancel all** asks first when it would throw away real work (#9599): 100 MB or
  more already copied, or an in-place upload that may be left partly written on the server. The
  question says how much is discarded and names those uploads; **Keep transferring** backs out.
  A queue that has copied little is still cancelled at once. Cancel all in **Open connections**
  asks the same question, and in the panel it is now set apart from **Clear finished**.
