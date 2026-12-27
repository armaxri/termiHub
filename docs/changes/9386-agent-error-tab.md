### Fixed

- A workspace tab for an offline agent now becomes a live session as soon as the agent connects,
  including when you reconnect the agent from the sidebar. It no longer stays on "Reconnecting…"
  when the agent connects but has no matching connection.
- That tab now uses the same failure screen as other connections. It says why in the agent row's
  words, keeps the full error behind Details, and offers Retry, Ping host, Edit remote agent and
  Close tab. A missing agent or connection says "not found" and offers no Retry.
- The tab strip shows that tab with its connection icon and the failed mark. The mark's tooltip
  says why the tab has no session.
