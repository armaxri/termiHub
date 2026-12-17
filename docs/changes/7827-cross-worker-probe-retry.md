### Fixed

- Remote agents: when two desktops list the same agent at the same moment, a
  session that nobody holds now shows as free on both. Before, one desktop
  could briefly see it as held by another desktop, or miss it from its list,
  until the next Refresh (#7827).
