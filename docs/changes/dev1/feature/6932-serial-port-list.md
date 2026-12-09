### Added

- The serial **Port** field names each detected port's device ("CP2102 USB to UART Bridge Controller
  — /dev/cu.usbserial-110", "USB Serial Device (COM5)"), says how many ports were found or that none
  were, and names the selected port's device. Works for ports on an agent too (agent protocol
  0.52.0); an older agent lists bare paths (#6932).
- **Serial port not found** lists the ports detected now as one-click **Use …** actions, the same
  USB device first when it was seen earlier in the session. The chosen port is used for this
  session; tick **Save the chosen port to the connection** to keep it (#6932).

### Changed

- On macOS the serial port list shows one `cu.*` entry per device and hides the `tty.*` duplicates
  (which wait for carrier and hang on most adapters), Bluetooth-Incoming-Port and debug consoles. A
  typed `tty.*` path still opens (#6932).
