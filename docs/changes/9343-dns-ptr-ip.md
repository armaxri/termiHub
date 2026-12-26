### Fixed

- Network tools: a DNS lookup of type PTR on an IP address (IPv4 or IPv6) now finds the
  address's name (#9343). It used to ask the address as typed and report "not found". The lookup
  asks the reverse name (`8.8.8.8.in-addr.arpa`, or the `ip6.arpa` name) and shows it with the
  answer. The field reads "Hostname or IP", PTR hints to enter an IP address, and an IP address
  asked for A or AAAA offers **Try PTR**. Remote agents get the same fix.
