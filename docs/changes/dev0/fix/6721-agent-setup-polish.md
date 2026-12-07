### Changed

- The agent setup dialog cuts a long install path or download URL in its middle, keeping the file
  name in view, and shows the full path on hover (#6721).
- The selected binary source in the agent setup dialog no longer repeats its description (#6721).
- A running agent setup reports its progress in one place: the setup dialog while it is open, a
  single toast only once it is closed (#6721).
- In a narrow sidebar, an installing agent keeps its name readable: "Installing…" drops its time
  first (#6721).
- An agent that is not installed offers one "Set up agent" action, in its reason line, instead of
  an extra unlabelled icon (#6721).
- The backend installs a systemd service only for Linux targets, whatever the caller asks (#6721).
