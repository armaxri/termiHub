### Fixed

- File transfers: an upload or download onto a file that already exists now replaces it only
  when you confirmed Replace. A file that appeared after the check, a retry from the Transfers
  queue and a transfer resumed after a restart are refused with "already exists" instead of
  silently replacing the file, and an upload refused this way asks again (#7734).
