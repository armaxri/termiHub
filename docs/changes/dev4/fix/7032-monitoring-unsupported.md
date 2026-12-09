### Fixed

- Status bar: a host whose stats probe cannot run (for example, no `sh` on the SSH command
  channel) now reliably shows "Monitoring unavailable" instead of sometimes staying on "Waiting
  for stats…" forever. The monitor's last status was dropped when it arrived together with the end
  of the stats stream (#7032).
