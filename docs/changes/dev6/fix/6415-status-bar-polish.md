### Fixed

- Status bar: the SSH chip and the host chip cut a long host name the same way, at a dot, so the
  whole domain and the port stay visible (`SSH: deploy@build-serv…example.com:22`) with no blank
  space after the "…" (#6415).
- Status bar: in a narrow window the host chip beside an SSH chip for the same machine shows only
  its icon, and the SSH chip shows "…" with the domain end, instead of two cut fragments (#6415).
- Status bar: in the "+N" popover a host's metrics are listed under the host's name, apart from
  services, plugins and agents. The popover keeps a small margin from the window edge and points
  at "+N" (#6415).
- Status bar: a schedule that will not run shows its "!" as a badge on the calendar icon, not as
  "1 !". Its tooltip and screen-reader name start with what is wrong, and the SSH chip's tooltip
  explains the shield after the port (#6415).
