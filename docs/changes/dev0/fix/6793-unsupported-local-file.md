### Changed

- On a host whose processor has no agent build, the agent setup dialog opens on "Use local file"
  with its path field focused. "Download from GitHub" and "Branch build" are disabled and say why,
  until a build for another processor is picked by hand (#6793).
- The unsupported-processor warning in the agent setup dialog offers "Choose local file…", which
  switches to the local file and opens the file picker (#6793).
