### Fixed

- Files: dropping files or folders from Finder or Explorer onto the transfer view now works like
  dropping them onto the File browser (#8999). On the server side they upload into the folder row
  under the pointer, otherwise into the folder shown, and show in the Transfers panel; on this
  computer's side they are copied there. The same overlay names the target folder and host, and
  while the connection is down it says why and nothing is uploaded. Before, the drop did nothing.
