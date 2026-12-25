### Fixed

- Plugins: when termiHub blocks a plugin request, the notification is now an
  amber warning, the tone every "Blocked" mark takes, instead of a blue note
  that vanished after 4 seconds. It stays until dismissed, is kept in Recent
  notifications, and offers "Show plugin", which opens the plugin's page with
  its permissions. It no longer points at the Log Viewer without a way there.
  A plugin that keeps being refused still raises at most one notification per
  30 seconds, and a newer one replaces the older (#8556).
