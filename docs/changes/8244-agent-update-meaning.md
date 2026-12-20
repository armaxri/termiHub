### Fixed

- Agent updates: a refused update now shows one meaning in the agent's update
  strip and in its notification. A refused signature, a missing permission or
  no write access is a failure in both (the red stop sign), where the strip
  showed a warning triangle before. An update older than the agent's own
  version is no longer reported as "Couldn't update the agent": both say
  calmly that no update is needed and there is nothing to do (#8244).
