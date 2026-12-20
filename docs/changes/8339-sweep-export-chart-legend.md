### Fixed

- Network tools: Ping sweep results have **Export** beside Copy, like the other tools, and each
  host's Status shows the same check mark and green tone as an open port in Port check instead of
  a plain "up".
- Network tools: the latency chart's legend names the dashed marker, "Lost reply" in Ping and "No
  response" in the HTTP monitor, once the chart has one.
- HTTP monitor: the check summary counts failed checks ("Failed: 3 (50%)") instead of using
  ping's "Loss".
