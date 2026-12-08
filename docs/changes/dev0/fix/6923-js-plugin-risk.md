### Fixed

- Plugins: the install and update dialog no longer says a JavaScript plugin
  "requests no special permissions". A protocol parser or status-bar widget now
  gets a warning that its JavaScript runs inside termiHub with full access to
  the app and your connections, and only weak isolation, the same words as
  Settings ▸ Plugins. Its permission list is headed "What it says it uses"
  (#6923).
