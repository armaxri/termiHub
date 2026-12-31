### Changed

- Agents: the Set up agent dialog leads in plain words ("termiHub installs its agent on …") and
  says the detected system in one line, such as "For Linux on ARM (aarch64)" (#9936). The source
  choice is now called "Where the agent comes from". The build and the install path are folded
  under Details, which opens by itself when no agent is built for the host's processor, a build
  for another processor is picked, or a local file is used. Update and replace keep their own
  wording.
