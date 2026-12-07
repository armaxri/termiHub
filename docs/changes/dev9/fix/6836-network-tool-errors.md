### Changed

- Network tools: a failed ping, traceroute, port scan, ping sweep, DNS lookup
  or open-ports listing now says what went wrong in plain words and offers one
  next step: look up a host name that does not resolve, or run a traceroute
  to a host that does not answer. The raw error text sits behind "Details"
  (#6836).
- Open ports: a permission error explains that only your own user's ports are
  visible and how to see all, and no longer shows "Click Refresh" below it
  (#6836).
- Network tools: DNS lookup's server field reads "DNS server" with "System
  default" when empty, and its button says "Start" like the other tools.
  Ping's fields read "Every (ms)" and "Count" ("Until stopped" when empty).
  "Run on" stays on one line (#6836).
