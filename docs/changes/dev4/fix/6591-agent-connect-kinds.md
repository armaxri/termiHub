### Fixed

- A remote agent that fails to connect now says why in the same words as a
  terminal tab: a timeout, a refused connection, a host that is not found or
  unreachable, a rejected sign-in, an SSH agent that is not ready and a
  rejected host key each get their own message instead of the raw error. The
  agent's row and its error dialog offer the same next steps: Edit
  connection (on the field to fix), Review key, and the command that starts
  the SSH agent, ready to copy. A connect started from another view says why
  in a toast with Show agent, which goes to the agent's row.
