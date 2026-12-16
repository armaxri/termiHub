### Security

- A host key remembered in termiHub no longer connects silently when
  `~/.ssh/known_hosts` records a different key for the server. The **Host key
  changed** dialog opens instead and names the key from each source. Scheduled
  runs keep refusing this case.
- Several connects to the same new server, such as a tab with tunnels or file
  browsing, now ask about its host key one at a time. Accepting one key can no
  longer leave a second, different key trusted for the server.
