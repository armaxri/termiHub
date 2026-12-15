### Fixed

- Remote agents: when two connections through the same agent open at once and
  one of them asks for a one-time code, the code dialog now belongs to the tab
  whose connection asked. Before, it could be attributed to the other tab, so
  closing that tab cancelled the wrong prompt (#7409).
