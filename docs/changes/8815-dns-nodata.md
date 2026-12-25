### Fixed

- DNS lookup: a name that exists but has no record of the chosen type (for
  example AAAA for a host without IPv6) now shows "No AAAA records for …" with
  one-click buttons to try another record type, and is recorded as a completed
  run. Before, it said "Name not found — check the spelling". "Name not found"
  now appears only when the name really does not exist, and a DNS server that
  does not answer or cannot be reached is named as the problem. Record counts
  read "1 record" and "2 records" instead of "record(s)" (#8815).
