### Security

- Dev builds of the agent are now signed with a separate dev key and carry a
  `-dev.<run>` version (for example `0.1.0-dev.4211`). A released termiHub
  desktop or agent trusts only the release key, so it refuses a develop build
  instead of treating it as the release. Dev builds still accept released
  agents (#7666).
- A dev and a released termiHub on the same machine no longer share downloaded
  agent binaries: the agent cache is kept per channel, so a dev download can
  never be deployed by the released app (#7666).
