### Fixed

- Network tools: a long ping now exports, copies and records every reply, not
  only its last 120. The latency graph still draws the last 120 replies and its
  title says so. A ping left running past 100,000 replies keeps the latest
  100,000 and says "Showing the last 100,000 of N replies" below the stats, in
  the copied text and at the top of the exported CSV (#9809).
