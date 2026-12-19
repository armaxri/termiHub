### Fixed

- Importing `~/.ssh/config` again no longer offers the hosts that are already there (#8111).
  With **Skip hosts already present** on, such a host is unticked, cannot be ticked and is
  muted, like in the template onboarding preview. The selection line counts only new hosts and
  reads "Nothing new to import" when there are none, and the disabled **Import** names its
  reason.
