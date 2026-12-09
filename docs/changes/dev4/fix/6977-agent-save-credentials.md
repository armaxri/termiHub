### Fixed

- A remote agent's "Save password" box now means what "Save credentials" means for saved
  connections (#6977): the saved password or key passphrase is used only while the box is on. The
  connect prompt's Save box starts as the agent's own setting, and saving from the prompt turns the
  agent's box on, so the next connect reads it.
- Turning an agent's "Save password" off and saving removes its saved password or passphrase. Agents
  that already had a saved secret without the box are switched on once, so nobody is asked again
  after the update.
