### Fixed

- HTTP monitor: the line under the form no longer says "Saved and started" once the monitor has
  stopped; it reads the monitor's real state and says it has stopped since (#6696).
- HTTP monitor: "Recent checks" no longer shows an empty table under a summary that counts checks
  when the page is taller than the window (#6696).
- Status bar: a host whose stats probe cannot run now says "Monitoring unavailable · the stats
  probe cannot run on this host" instead of "no shell for stats", which contradicted the open
  terminal, and no longer offers a Retry that could only fail the same way. The tooltip explains
  that the probe runs on a separate command channel (#6696).
