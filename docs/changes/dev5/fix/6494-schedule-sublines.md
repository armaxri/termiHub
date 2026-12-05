### Fixed

- Two schedules whose automations share the start of their names no longer
  read the same: the "… on …" line under each schedule now keeps the word the
  automation names differ by ("K…production cluster", "Kube…staging cluster")
  instead of cutting both to "Kubernetes exec for…" (#6494).
