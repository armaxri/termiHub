### Fixed

- HTTP monitors: a down alert now names the monitor ("Shop is down: HTTP
  503") and offers Open, which shows that monitor's checks. A monitor whose
  first check fails, also after a restart, now alerts too. The Network tools
  icon shows how many running monitors are down until each recovers or is
  opened, and a healthy monitor reads "Up" instead of "Running" (#6829).
