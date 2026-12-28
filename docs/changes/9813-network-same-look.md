### Changed

- Network tools look like the rest of the app: the TCP fallback note, DNS's
  "is an IP address, ask for PTR" hint (with its **Try PTR** button) and the
  "run history is off" note are the app's info callout, and DNS's "PTR for …"
  is a plain caption above the records. A running ping says so once, without
  a second "Waiting for first reply…" line. The Copy button's hint is the
  app's tooltip, the Run on bar no longer shows a second system tooltip, and
  Ping sweep's "Large ping sweep" confirm has the same warning look as Port
  check's "Large scan" (#9813).
