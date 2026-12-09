### Changed

- The Linux builds now run on Ubuntu 22.04, Debian 12 and Raspberry Pi OS (64-bit)
  Bookworm: they are built on Ubuntu 22.04 and need glibc 2.35 or newer instead of 2.39.
  The release install checks now also install and start the `.deb` and AppImage on
  Ubuntu 22.04 (#7226).
