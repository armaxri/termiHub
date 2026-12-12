### Fixed

- A server or monitor on a remote agent that is slow to start no longer
  freezes the Services view for every other service on that agent: their
  status, Start and Stop keep answering while it starts.
- Stopping a service on a remote agent while it is still starting now cancels
  the start straight away, instead of doing nothing until the start finishes.
