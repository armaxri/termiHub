### Changed

- Host monitoring: a background-host alert names `user@host` when another monitored tab is on the
  same machine, and adds the tab title when even that is shared, so two tabs on one host are told
  apart (#9342).
- Host monitoring: a monitor that went offline is amber on its notification, the status-bar
  chip's dot and its menu line; critical usage is red on all three. Host lines in the chip's menu
  carry the same state glyph as down HTTP monitors (#9342).
- Settings ▸ Monitoring: the **Critical at** and **Alert when a host needs a look** hints name the
  metrics that alert (memory, disk and swap) and say that CPU does not (#9342).
