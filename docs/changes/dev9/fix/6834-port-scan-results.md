### Changed

- Port scanner: a range (CIDR) scan now lists open ports only by default, with
  a "Show: Open only / All" choice and a count of the hidden results; the
  footer still counts every result. Rows of a multi-host scan are grouped by
  host, each host showing its number of open ports (#6834).
- Port scanner: open, closed and filtered each have their own colour and icon,
  "filtered" is explained ("no answer: a firewall probably drops it"), and a
  new Service column names well-known ports (ssh, http, mysql, postgres, rdp,
  vnc …). The CSV export carries the service too (#6834).
