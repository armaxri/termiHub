### Fixed

- A tunnel or file server on a remote agent that cannot open its port now says why in the same
  words as on this computer, naming the agent, instead of raw system text. A port below 1024 says
  "Port 80 needs administrator rights on Build server." and offers **Use 8080** (a port the agent
  checked is free there) or **Change the port**. An address the agent no longer has says so and
  offers **Choose who can open it**.
- **Choose who can open it** now opens the tunnel or file-server settings scrolled to the
  **Who can open it** group, with the focus on its chosen option.
