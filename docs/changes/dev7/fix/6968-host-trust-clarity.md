### Changed

- SSH host keys: a trust prompt for a jump host now says so. A "Via" line
  reads "Jump host 1 of 2", and the target's prompt says how many jump hosts
  it is reached through, so a host that is not the connection's own is
  explained instead of looking like an attack (#6968).
- Settings ▸ Trusted hosts explains that hosts in your `~/.ssh/known_hosts`
  are trusted too and are managed there, and that replacing a changed key in
  termiHub does not edit that file (#6968).
- Settings ▸ Trusted hosts shows each remembered key's type and the date you
  trusted it, and gets a filter field once more than 8 hosts are remembered.
  Keys remembered before this version show without these details (#6968).
