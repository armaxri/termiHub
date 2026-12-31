### Fixed

- Connections search: at the narrowest sidebar, **Connect to <user@host>** keeps the user and the
  end of the host and draws a "…" where it is cut (`Connect to ops@…xample`), instead of losing
  the user and clipping the host's end (`Connect to newhost.exam`) (#9897). The tooltip still
  names the full target.
