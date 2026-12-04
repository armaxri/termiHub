### Fixed

- Windows and Linux: when a window's web content process crashes (the WebView2 renderer or the
  WebKitGTK web process), termiHub now logs it and reloads the window's page instead of leaving it
  blank or frozen, as it already did on macOS. Sessions keep running in the background (#6373).
