### Fixed

- Status bar: each metric (CPU, Mem, Disk, Swap, Net) names the host it measures in its tooltip
  and screen-reader name ("Disk 91% on build-server.example.com"), so a metric beside an icon-only
  host chip still says whose number it is (#6421).
- Status bar: the "+N" popover lists the host's metrics still in the bar under the host's name,
  marked "(shown in bar)". Background sessions, services, plugins, agents and the branch chip sit
  under their own "App" heading (#6421).
- Status bar: a schedule that will not run leads with that count ("1 schedule will not run · 1
  on"), so in a narrow window it shows the warning colour and that count alone, with no "!"
  beside it (#6421).
- Status bar: the caret of the "+N" popover is clearly visible, and "+N" reads pressed while the
  popover is open. Hovering the SSH chip's shield names what it means (#6421).
- Tabs: a `user@host` tab title cuts its host at a dot, keeping the whole domain, the same way the
  status bar does (`deploy@build-se…example.com`) (#6421).
