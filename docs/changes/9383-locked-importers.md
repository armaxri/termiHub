### Fixed

- Settings ▸ Import & migration: while a newer termiHub's connections or
  workspaces are locked, the page says so at the top, with **Get the latest
  version**, **Show in folder** and **What happened?**, which reopens the
  recovery dialog. The importers that would write them (MobaXterm, PuTTY,
  `~/.ssh/config`, CSV onboarding and the connections and workspaces JSON
  imports) are off up front with the reason, which keyboard focus also shows,
  instead of failing on save (#9383).
