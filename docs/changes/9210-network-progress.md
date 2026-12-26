### Changed

- Network tools: a running ping sweep, port check and traceroute now say how
  far along they are, with a progress bar above the results. The ping sweep
  shows "Swept 37 of 254 · 3 up", the port check "Checked 1,200 of 65,536 ·
  4 open", and both add the time left once about 5% is done. The traceroute
  shows "Tracing… hop 7 of up to 30". A ping sweep run on an older agent keeps
  the previous "N up so far" line (#9210).
- Network tools: a ping sweep tab opened for an agent now runs on that agent,
  like the other tools, instead of following the tool's "Run on" choice
  (#9210).
