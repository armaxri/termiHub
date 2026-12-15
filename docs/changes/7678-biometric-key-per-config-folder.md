### Fixed

- Passwords: an installed termiHub and a portable copy on the same computer no longer
  overwrite each other's Touch ID / Windows Hello unlock key. Before, turning on biometric
  unlock in one copy turned it off in both after the next unlock. Existing setups keep
  working without being turned on again (#7678).
