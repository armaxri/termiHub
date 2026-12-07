### Fixed

- A running agent setup now shows how long it has taken, beside "Installing…" on the agent row and
  in the setup dialog. After a minute without progress it says the setup may be stuck and offers
  Show setup and Cancel setup, instead of a busy dot that spins forever (#6692).
- The agent setup dialog offers "Install systemd service" only for Linux hosts, no longer for macOS
  (#6692).
- A host without the termiHub agent is shown as a neutral next step ("Set up agent"), no longer as
  red error text with "Show error" (#6692).
