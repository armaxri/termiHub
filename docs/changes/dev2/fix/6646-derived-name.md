### Changed

- A new connection no longer needs a name before it can be saved. While
  **Name** is empty, it shows a name taken from the target, such as
  `ops@build.example.com` for SSH, `/dev/ttyUSB0` for serial or the container
  for Docker, and saving uses it. A name you type is kept as typed, and a
  derived name that is already used in the folder gets a number (#6646).
