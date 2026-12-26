### Fixed

- File transfers: a running transfer that receives no data for about 10
  seconds says so ("No data for 12s…", amber) instead of showing a silently
  frozen bar until it is retried a minute later. The notice clears as soon
  as data arrives again (#9176).
