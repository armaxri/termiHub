### Changed

- Remote agents: a connected agent's menu leads with the work: New shell
  session, New serial session, New connection and New folder come first, then
  Running sessions…, Refresh sessions and Update agent…, then Disconnect and
  Shut down agent… in a group of their own before Move, Edit, Rename and
  Delete (#8522).
- Remote agents: Disconnect and Shut down agent… say how they differ.
  Disconnect reads "Only this termiHub disconnects; the agent keeps running.",
  Shut down agent… reads "Stops the agent on the host.", and its confirm says
  so before the counts of what ends and keeps running (#8522).
- Remote agents: Running sessions… draws a list glyph, so it no longer shares
  the shell glyph with New shell session beside it (#8522).
