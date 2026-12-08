### Fixed

- Status bar: the update chip follows the update. It reads "Downloading 42%"
  during an in-app download and "Restart to update" once only a restart is
  left; clicking it then restarts into the new version (#6899).
- Status bar: after "Skip this version" the chip turns neutral ("Skipped
  v1.2", no dot) and opens Settings ▸ Updates when clicked, instead of doing
  nothing (#6899).
- Update popup: "Skip this version" now offers "Skipped v1.2 · Undo", which
  brings the update back (#6899).
- Updates: the "Update downloaded and verified" message has a
  "Restart to update" button (#6899).
