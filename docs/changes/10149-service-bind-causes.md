### Fixed

- A tunnel or file server on this computer that cannot open its port now says why in words, with
  a fix, instead of raw system text such as "Failed to start local forwarder: … (os error 13)".
  A port below 1024 on Linux says it needs administrator rights and offers **Use 8080** (a port
  termiHub checked is free) or **Change the port**. An address this computer no longer has, as
  after a network change, says so and offers **Choose who can open it**.
- The tunnel and file-server editors warn under a port below 1024 on Linux that only an
  administrator may open it. Saving is still allowed.
