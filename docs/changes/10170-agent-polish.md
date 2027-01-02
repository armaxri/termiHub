### Fixed

- In Export diagnostics, an agent's name reads in the same font in every row. Before, the log-files
  and "Not included" rows drew it in monospace and the crash-report rows in the UI font. File names
  in the bundle stay monospace.
- An agent's crash report names its agent in the viewer's title, whether it was opened from the
  agent's crash reports or from its crash notice.
- The strip under an agent whose host still runs a root service from an earlier setup stays compact
  in a short window: its two buttons share a row, and with "Or remove it as root" opened the command
  scrolls in a short block, so Copy command stays in view.
