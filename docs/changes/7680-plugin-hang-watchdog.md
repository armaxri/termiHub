### Fixed

- Plugins: a plugin whose main call is stuck is now stopped as "not responding" even while
  another of its threads keeps using termiHub's file or network access (#7680). Before, that
  background traffic kept the stuck plugin alive and its tab frozen for good. A plugin's network
  connection attempt, including the name lookup, now also has one overall time limit.
