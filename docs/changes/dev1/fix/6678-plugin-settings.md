### Changed

- Settings ▸ Plugins: **Add a plugin** puts every install route side by side: **Browse…** lists
  the plugin index, **From file…** picks a `.termihub-plugin` package (the same review as the
  Plugins view's "Install from file…") and **From URL…** opens the URL and SHA-256 form. The
  plugin index URL is folded under "Use a different plugin index" (it stays open while a custom
  index is set). The empty state points at these routes, and its button now reads "Show plugins
  in the sidebar". Settings search finds each route. Install checks are unchanged (#6678).
