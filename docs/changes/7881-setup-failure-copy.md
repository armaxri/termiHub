### Fixed

- An agent setup that fails after its dialog closed now says what went wrong in
  plain words with one next step, in the setup tab and in its notification, the
  same way the setup dialog does. The raw error text stays behind Details.
- When no agent build is published for this version and processor (HTTP 404),
  the setup says so and points to a local file, instead of telling you to check
  your internet connection.
- After a failed download, Set up again opens on Use local file and says that
  the last download failed, instead of repeating the same download.
