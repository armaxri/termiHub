### Changed

- In the Automation history, a run started from the command palette or by hotkey says so on its row
  ("from palette", "by hotkey"), so it reads apart from one you ran by hand (#6259).
- Filtered to one automation, a run another automation started keeps the caller's name readable and
  cuts its end instead of its middle (#6259).
- A tunnel or file server whose stop waits for its agent reads "Stopping" on its row, as in its
  Activity (#6259).
- A `localhost` address of a service on an agent names that agent ("only on build-box") (#6259).
- The note under **What happened** reads the same for every service and says what it counts: the
  last 200 events (#6259).
- "Changes apply when it restarts" shows on a running service's **Settings** tab only, not on
  **Activity** (#6259).

### Fixed

- In the filtered Automation history, **Started by** is a link again: it clears the filter and opens
  the run that started this one (#6259).
