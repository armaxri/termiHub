### Fixed

- Opening the connection editor or the session picker no longer freezes the whole app while
  termiHub checks whether Docker or Podman is running. On Windows a starting Docker daemon could
  hold every tab, click and save for up to a minute; the check now runs in the background and
  only the Docker option waits for it. The start-up check for VS Code no longer blocks the app
  either (#6423).
