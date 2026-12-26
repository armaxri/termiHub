### Changed

- Remote agents: the New remote agent editor now has the same footer as every
  other connection editor. **Test** checks the agent's SSH host, port, user and
  sign-in and shows the result beside the button, with "Go to <field>" on a
  failure; its success line says the agent itself was not checked. **Save and
  connect**, the primary action for a new agent, saves the agent and connects it
  the way the sidebar's Connect does (#9358).
