### Changed

- Host monitoring: the status bar, the host menu's usage and per-core bars and the legend
  under them use one colour scale, amber from 90 % and red from 95 % by default. Before, the
  menu turned amber from 70 %, so the same reading had two colours (#9205).
- Host monitoring: the Settings hint no longer promises power events. It names what is
  collected: CPU, memory, disk and network (#9209).
- Host monitoring: the Disk reading names the filesystem it covers, for example
  **Disk (/)** or **Disk (Data)** (#9209).

### Added

- Settings ▸ Monitoring: **Warn at** and **Critical at** set the colour thresholds (#9205),
  and **Refresh every** sets the refresh interval new monitors start at (#9209).
- Host monitoring: a host in a background tab that stays critical or goes offline raises a
  notification (kept under the notification bell) and a status-bar chip, the way down HTTP
  monitors do. Down HTTP monitors share that chip. **Alert when a host needs a look** in
  Settings ▸ Monitoring turns it off (#9206).

<!-- system-test-gap: #9218 the real-app system test for host alerts and thresholds is filed; unit and component tests cover them -->
