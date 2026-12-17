### Changed

- The agent setup dialog says how far each binary source is trusted before you
  pick one: the GitHub download is signed and checked before install, a branch
  build is not signed and installs an Unverified agent, and a local file is
  verified only if a `.sig` file sits next to it.
- In a development build, the GitHub download names its dev channel (develop or
  main) instead of calling it the released agent.
