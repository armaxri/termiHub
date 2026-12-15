### Fixed

- RDP: the RDP client is updated to the IronRDP releases of 2026-12-11 (#5139). A session no
  longer ends when the server sends a keyboard indicator, IME status, beep or broker status
  notification. Clipboard, drive and display-control traffic is handled more robustly: a server
  can no longer grow a static channel message past its declared length, data on a declined
  dynamic channel is dropped instead of ending the session, and a reopened display-control
  channel waits for the server's capabilities before a resize is sent. Remote clipboard format
  lists are capped at 1024 formats, and several RemoteFX, Progressive and ClearCodec decoding
  fixes apply.
