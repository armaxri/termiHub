### Fixed

- File servers: in a file server's Activity, a failed request now says why on its own line under
  the request, instead of only in a hover tooltip, and is marked by the failure glyph beside its
  status, not by red alone (#9822). A log that cannot be read again says so with the shared
  failure line. Clear hides the requests at once and offers Undo; the log is cleared once the
  Undo window ends.
