### Fixed

- Network tools: Stop now ends every tool the same way, with a neutral line
  where the results summary goes: "Ping stopped after 12 replies", "Trace
  stopped after 5 hops", "Port check stopped after 40 ports", "Sweep stopped
  after 30 hosts" or "Lookup stopped". A stopped DNS lookup no longer shows a
  red "The tool failed", and its Start button turns into Stop while it runs,
  as in the other tools. A Stop that fails now says "Couldn't stop the …" and
  the run stays marked running instead of claiming it stopped (#9810).
