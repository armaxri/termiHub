### Security

- Plugins: on Linux and macOS, a `filesystemPaths` entry written as a Windows
  network path (`//server/share/folder` or `\\server\share\folder`) now grants
  nothing, like other Windows-form entries. Before, a `//server/share/folder`
  entry gave the plugin the local folder `/server/share/folder` while the
  consent screen showed a network share (#7688).
