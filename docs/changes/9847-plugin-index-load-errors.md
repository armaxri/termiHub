### Fixed

- Plugins: when Settings ▸ Plugins ▸ Browse… cannot load the plugin index, it now says
  "Couldn't load the plugin index" with the reason, a Retry button and the next step that fits
  the cause (#9847). An index refused because its signature could not be verified says so and
  that nothing was installed, instead of reading like being offline. A custom index names its
  host and offers to switch back to the default index; otherwise From file… and From URL… are
  pointed out.
