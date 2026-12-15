### Fixed

- RDP: pasting a file from the shared folder on an xrdp server gives its contents again instead of
  an empty file (#7518). The IronRDP update of #5139 refused the server's file requests because
  they name a clipboard lock that xrdp never takes.
