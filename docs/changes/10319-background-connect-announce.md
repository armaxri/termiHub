### Fixed

- Screen readers now hear when a tab that is not on screen fails its first
  connect or is refused sign-in, for example "db-replica could not connect
  (background tab)." Several such tabs from one workspace launch are read as
  one sentence. The tab on screen still speaks through its own overlay, and a
  background connect that succeeds stays silent (#10319).
