### Fixed

- Remote agents: a remote agent that signs in with the SSH agent and fails
  because the SSH key agent on this computer isn't running or holds no keys now
  says so, instead of "SSH agent not ready.", which read as the remote agent
  failing. The row, its menu and the Show error dialog lead with
  **Set up SSH agent**, which opens the same setup terminal an SSH connection
  uses, then **Copy ssh-agent command**. The remote agent editor now shows the
  **Set up SSH agent** button under Method when Method is SSH agent (#9467).
