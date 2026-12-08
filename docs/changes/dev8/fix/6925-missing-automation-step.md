### Fixed

- An automation whose "Run automation" step runs a deleted automation no longer
  starts, runs the steps before it and then stops half-way. When that step would
  stop the run, the run is refused before step 1: the row says **Cannot run** with
  **Choose one**, the palette and menus say why, and the editor's footer explains
  why **Save and run** is unavailable. A step marked to continue on error, or one
  in a branch, still runs and is reported as before (#6925).
