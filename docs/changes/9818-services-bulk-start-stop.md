### Added

- Services: the menu of a row in a multi-selection now starts, stops or restarts the selected
  tunnels or file servers: **Start N**, **Stop N** and **Restart N** come first, each naming how
  many it acts on, for example "Stop 2 (1 is already stopped)". Stop and Restart ask once, as
  **Stop all** does. Space on a selected row starts the stopped ones, or stops the running ones
  (#9818).

<!-- system-test-gap: #9825 the bulk Start / Stop / Restart N of file servers needs a step in test_list_multi_select.py -->

### Fixed

- Services: the "N selected · Clear" line shows under the header of the selection's group, as in
  Automations, and the bulk menu no longer opens on a lone separator (#9818).
