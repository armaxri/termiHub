### Changed

- Traceroute: the sidebar lists it under "Quick actions", right after "Ping
  host…"; the section for this computer is now called "This computer" (#6835).
- Traceroute: the "Router" column shows each router's name with its address
  ("fritz.box (192.168.1.1)") when a reverse lookup finds one, and just the
  address otherwise. Names are looked up alongside the trace, with a short
  timeout, so a slow resolver never stalls it (#6835).
- Traceroute: a hop that did not answer reads "No reply", with a note that
  silent routers are common and do not mean the route breaks there (#6835).
- Traceroute: the footer says whether the trace reached the target, in how
  many hops, and the target's round trip ("Reached example.com in 5 hops ·
  21 ms round trip", or "Did not reach … after 30 hops") (#6835).
