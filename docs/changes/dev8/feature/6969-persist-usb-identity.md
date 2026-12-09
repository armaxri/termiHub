### Changed

- **Serial port not found** remembers which USB device was last on a port across restarts, so a
  renamed adapter is still marked **Same device** and listed first after termiHub restarts, for
  ports on this computer and on agent hosts. Only the vendor id, product id and serial number are
  kept (at most 64 ports), they are left out of backups, and deleting an agent forgets its ports
  (#6969).
