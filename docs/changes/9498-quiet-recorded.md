### Fixed

- Notifications: an agent setup failure or a refused agent update that showed no toast, because
  the agent's setup tab or update strip already said so, now still appears in Recent notifications
  (#9498), with its **Retry** or **Set up agent…** button. Before, it could no longer be found once
  the tab or strip was closed. HTTP monitor alerts raised while their row shows now keep their
  **Show monitor** link there too.
