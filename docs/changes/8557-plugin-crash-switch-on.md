### Fixed

- Plugins: when termiHub switched a plugin off after repeated crashes, the session's crash strip
  now opens the plugin's own page in Plugins with **Switch on…**, the one place its Switch on button
  is, instead of Settings ▸ Plugins (#8557). The plugin's page now shows the last exit reason
  (for example "Plugin process exited with signal 11") under "Switched off after 3 crashes", in
  the same words as the strip.
