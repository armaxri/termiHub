### Fixed

- File servers: Clear in a file server's Activity now clears only the requests that were shown
  when it was pressed (#9830). A request that arrives during the Undo window stays in the log once
  the window ends, and the request, error and top-list counts count only the requests that stay.
