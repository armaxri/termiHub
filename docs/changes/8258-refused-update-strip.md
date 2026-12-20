### Fixed

- Agent updates: when the agent refuses an update or the update fails, the
  update strip's buttons no longer flash the green success look for a moment
  (#8258). A refused update never reads as "it worked".
- A refused signature now gives one next step in the error and in the update
  strip alike: set the agent up again from this termiHub, which installs a
  copy termiHub verifies itself, and report it if it happens again (#8259).
  The error no longer says "Don't retry" next to the strip's **Set up
  agent…**. Every other refusal names the same next step in both places, and
  the error names the agent in its title so the next step is never cut off.
