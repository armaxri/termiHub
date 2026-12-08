### Added

- The serial **Baud rate** picker lists every common rate, from 300 to 3000000 (74880 for ESP32 /
  ESP8266 boot logs, 230400 to 921600 for flashing, 1500000 for Rockchip / Allwinner consoles),
  plus **Custom…** for any other positive rate (#6931).
- Switch the baud rate of an open serial tab without reconnecting: click the serial chip in the
  status bar, or use **Baud rate** in the tab's serial menu, and pick a rate or a custom one. The
  port is reconfigured in place and the scrollback marks the change. **Save … baud to the
  connection** keeps the new rate; otherwise the connection keeps its saved rate. Works for serial
  ports on macOS and Linux, directly or on an agent (agent protocol 0.51.0); Windows keeps the
  rate fixed while the port is open (#6931).
