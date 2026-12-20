### Changed

- Failed transfers always show: the status-bar count and the file browser's
  transfer line name them beside the running count ("1 transferring · 2
  failed"), with the failure mark, so a failure no longer reads as "finished"
  or hides behind "in progress".
- In the Transfers panel a failed transfer's reason takes one line (its tooltip
  has the whole text), so the "Retry won't help" hint under it stays on screen.
- Transfer rows use the app's meaning marks: Cancel shows the stop square, a
  cancelled transfer's bar is grey instead of red, and a failed status shows
  the failure mark.

### Added

- **Retry failed** in the Transfers panel retries every failed transfer in one
  click. **Clear finished** replaces **Clear completed** and also removes
  failed and cancelled transfers.

<!-- system-test: tests/system/tests/test_transfer_queue.py -->
