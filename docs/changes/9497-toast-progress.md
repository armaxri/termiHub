### Changed

- Notifications: work running in the background now shows one kind of progress toast, and it
  always has **Hide** (#9497). Hide takes the toast away while the work goes on; its outcome still
  shows. A scheduled run's toast now also has **Stop**, which stops its typing on every terminal.
  When you close the agent setup dialog mid-setup, its toast now shows the current step and has
  **Cancel**. Agent updates (yours, or one started from another termiHub) and "Reconnecting N tabs"
  get Hide too.
