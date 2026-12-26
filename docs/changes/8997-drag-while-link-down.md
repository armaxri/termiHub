### Fixed

- Files: while a session's link is down or reconnecting, a drag into the sidebar file browser or
  across the transfer view now says up front that it can't land: the drag chip shows the "no" sign
  with the reason ("Reconnecting to build box… Changes wait until it is back."), folders draw the
  refused look instead of the move-into one, and a drag from Finder or Explorer shows the same
  refusal in the drop overlay and uploads nothing (#8997). Before, the chip still offered the move
  or copy and the refusal only appeared as a toast after the release.
