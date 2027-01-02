### Changed

- Network tools: the Ping and HTTP monitor charts now read like Monitoring ▸ View
  history. The line over the chart gives the latest, peak and average response
  time ("12.2ms · peak 14.6ms · avg 12.9ms"), the line under it says what the
  chart covers ("Last 8 s · every 1 s"), and a point's value shows only while you
  point at it. The chart no longer says "Elapsed: 7 s" when nobody is pointing at
  it, and everything is in the UI font. The stats under Ping say their counts in
  words ("8 sent · 7 received · 12.5% lost"), and the HTTP monitor's say
  "6 checks · 3 succeeded · 3 failed (50%)". Copy and Export keep their text
  (#10074).
