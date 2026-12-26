### Fixed

- Remote agents: a failed agent setup now stays on the agent's row after its
  setup tab is closed. The row is red, says "Setup failed:" and what went
  wrong, in the setup toast's words, and offers Set up again first and then
  Show error. The status-bar agents chip counts it as failed. Starting another
  setup, a connect attempt or a successful connect clears it; like the other
  setup states it is not kept across a restart (#9168).
