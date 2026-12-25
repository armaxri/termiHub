### Fixed

- Network tools: when ICMP isn't allowed and Ping or Ping sweep fall back to a TCP connection,
  a host that can't be reached no longer shows replies. Only a connection that is accepted or
  refused counts as a reply; "unreachable" and the other errors count as lost. Both tools now
  say that they timed a TCP connection to port 80 instead, in the same words, and that a host
  that blocks port 80 looks unreachable (#8814).
