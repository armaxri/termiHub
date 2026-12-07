### Changed

- A failed **Test** in the connection editor now shows beside the button, like
  a successful one, instead of in a toast. It uses the same headings as the
  connect screen ("Host not found", "Connection refused", "Timed out"), with
  the server's own words behind **Details** and a **Go to** step that focuses
  the field to fix, such as the port or the user name (#6645).
- A successful Test now says what it reached, for example
  "Reached ops@build.example.com:22", "Opened /dev/ttyUSB0" or
  "Found container web-1", instead of the connection's name (#6645).
