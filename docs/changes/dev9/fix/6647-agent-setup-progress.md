### Changed

- Agent setup: the dialog now says which step of how many is running ("Step 3
  of 5 · Uploading the agent") and shows the binary upload as a progress bar
  with sizes and a percentage ("3.0 MB of 12.0 MB · 25%"), so a slow link no
  longer looks stuck (#6647).
- Agent setup: a failed setup names what went wrong in plain words (cannot
  reach the host, sign-in rejected, no write access, disk full, no agent for
  this platform, download failed, unusable install path) with one thing to try
  next. The raw error text is still there behind Details (#6647).
