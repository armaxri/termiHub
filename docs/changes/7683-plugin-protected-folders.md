### Security

- Plugins: a plugin can no longer declare termiHub's own install folder (including the whole
  `termiHub.app` bundle and the AppImage's folder), or a location whose files run as code at login,
  launch or in every new shell, as a filesystem folder. These include LaunchAgents, XDG autostart,
  systemd user units, cron, the Windows Startup folders, shell startup files such as `~/.bashrc`,
  and `~/.ssh` and `~/.gitconfig`. Every declared folder is writable, so such a folder would have
  let the plugin run code outside its sandbox (#7683). A folder that contains one of them, such as
  `~/Library` or `/etc`, is refused too.
