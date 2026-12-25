### Added

- Network tools: a saved Wake-on-LAN device can hold an optional host. After a
  send to it, a **Ping** button named after the host opens Ping on it, so you can
  check that the device woke. Devices saved earlier keep working without one (#8818).

<!-- system-test: tests/system/tests/test_network_tools.py -->

### Changed

- Network tools: Wake-on-LAN no longer shows a green success after a send. It
  says the packet was sent and that the device may take a minute to start,
  because Wake-on-LAN gets no reply (#8818).
