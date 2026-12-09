### Added

- A reconnecting agent row has a **Stop reconnecting** button and menu item. Its line names the
  cause when it is known ("Connection timed out — reconnecting…")
  ([#7125](https://github.com/armaxri/termiHub/issues/7125)).

### Changed

- While an agent reconnects, its context menu offers only Stop reconnecting, Edit and Delete:
  Shut down, Running sessions…, Refresh sessions and the new-session items wait until the
  link is back ([#7125](https://github.com/armaxri/termiHub/issues/7125)).
- An in-flight agent connect is stopped with **Abort** in both the button and the menu; a failed
  abort reads "Couldn't abort the connect to …". The coordinated-update toast's action reads
  **Stop reconnecting** instead of Cancel ([#7125](https://github.com/armaxri/termiHub/issues/7125)).
