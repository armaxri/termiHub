### Fixed

- Plugins: Settings ▸ Plugins no longer loses a plugin's settings (#9951). When a plugin's saved
  settings can't be read, its card says so with Retry and shows no form, instead of showing the
  defaults as if they were saved and writing them over the stored values on the next edit. An edit
  made just before leaving Settings is now saved. A failed save shows "Not saved" and the reason
  with Retry on the plugin's card.
