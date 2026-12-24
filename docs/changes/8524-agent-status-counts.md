### Fixed

- Remote agents: the status-bar agents chip now names each count by its state
  ("1 connected · 2 failed") instead of "1 agent · 2 failed", and it no longer
  counts an agent whose host has no agent installed as failed while its row
  reads "Offline". The lines under an agent (loading, empty, not connected,
  reconnecting) share one indent, and a connection list that could not load
  reads as a red failure line with Retry (#8524).
