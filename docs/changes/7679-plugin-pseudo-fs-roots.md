### Security

- Plugins: a plugin can no longer declare `/proc`, `/sys` or `/dev` (or a folder below them, or a
  symlink leading there) as a filesystem folder. termiHub reads files for a plugin outside its
  sandbox, so such a folder would have exposed termiHub's own memory, including decrypted saved
  passwords, and its open files (#7679). Named pipes, sockets and device files inside a declared
  folder are refused too, so they can no longer hang termiHub.
