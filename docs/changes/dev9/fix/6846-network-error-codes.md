### Changed

- Network tools: a failed ping, traceroute, port scan, ping sweep, DNS lookup
  or open-ports listing is now recognised by a machine code from the backend
  (and from an agent with protocol 0.50.0 or later), not by its English text.
  The plain-language explanation and next step therefore also appear when the
  system's error text is in another language. An older agent still gets the
  explanation where its text is recognised (#6846).
