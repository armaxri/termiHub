### Fixed

- On a shared SSH host the remote agent now works for every user, not just the first one who
  started it. Each user's agent keeps its session sockets in a private directory of their own
  (`~/.termihub/<host-tag>`, or `/tmp/termihub-<uid>` when the home directory cannot be used)
  instead of under a shared `/tmp/termihub` that the first user owned. The directory must be
  owned by the user, mode `0700` and not a symlink, or the agent refuses it. Sessions started
  by an older agent are still recovered after the update (#7298).
