### Fixed

- Workspaces: a workspace tab or reopened tab whose saved connection was deleted no longer opens
  as a local shell and no longer runs its startup command on this computer (#8957). It opens as
  a placeholder tab named "Deleted connection “…”" that says the tab will not open, with
  **Pick another connection…** and **Close tab**. The "Reopen your tabs" prompt lists such a tab
  unticked with the warning "connection deleted", and deleting a connection now names the
  workspaces that open it.
