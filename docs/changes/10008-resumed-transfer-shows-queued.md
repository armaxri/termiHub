### Fixed

- Transfers: a transfer resumed (or retried) while its connection already runs as many
  transfers as it can now reads "queued" until it starts. Before, Resume all on a busy
  connection left those rows reading "paused" (#10008).
