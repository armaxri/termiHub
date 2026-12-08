### Fixed

- Plugins: Disable in a plugin's detail tab now asks first when it would end
  that plugin's open sessions ("Disable Kubernetes Exec? This ends its 2 open
  sessions."). The Uninstall confirmation also says how many saved connections
  use the plugin and will stop working until it is reinstalled (#6924).
- Plugins: updating a plugin no longer turns a disabled plugin back on. The
  update dialog says "It stays disabled", and also says when the update ends
  the plugin's open sessions. Settings that no longer fit the new version are
  named after the update instead of being reset silently (#6924).
- Plugins: if a plugin installs but fails to start, the install dialog now
  closes and shows the plugin's detail tab with the error, instead of staying
  open with an Install button that would install it again (#6924).
