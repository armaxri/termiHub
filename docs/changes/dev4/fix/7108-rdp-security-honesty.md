### Fixed

- RDP: Security "NLA" now requires Network Level Authentication. A server without NLA refuses
  the connection instead of falling back to TLS, where the password is typed on the remote login
  screen (#7108).
- RDP: the "Legacy RDP (insecure)" Security option is removed. termiHub cannot speak Standard RDP
  Security, and the option silently used TLS. Saved connections that chose it now use Auto, which
  still reaches every server the old option did (#7108).
- RDP: a server that refuses the offered security now shows "The server's security type isn't
  supported" with a hint that names the Security setting to change, and Edit connection opens
  that setting. Details names the server's failure code (#7108).
- RDP: "Ignore certificate errors" is now sentence case (#7108).
