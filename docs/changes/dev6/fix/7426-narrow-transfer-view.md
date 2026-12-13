### Fixed

- In a narrow window (800x600 with the sidebar open) the file transfer view
  stacks its panes, the remote one below the local one, so each keeps its full
  width and its file names stay readable. The copy buttons sit between them,
  pointing down and up.
- Short file names that fit are shown whole again on Linux. A name such as
  `report.txt` was cut in its middle (`repo…txt`) although its column had room.
