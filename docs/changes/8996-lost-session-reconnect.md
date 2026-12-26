### Fixed

- Files: when a session behind the sidebar file browser or the transfer view's remote pane can't be
  resumed, the lost-link line now says so and offers **Start new shell**, the terminal's own next
  step, instead of asking to reconnect with no button to do it (#8996). A listing that fails while
  the link is down no longer adds a second notice with a second Reconnect button; the line names
  the lost connection once.
