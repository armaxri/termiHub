### Fixed

- Transfers: a failure toast no longer offers Retry when the Transfers row says Retry won't help
  (#9743). For no permission, no free space or a missing path, the toast shows the row's "Retry
  won't help until …" hint and a Show transfers button. A folder copy or multi-file failure toast
  counts and retries only the files a retry may fix, as "Retry failed (N)". The single-file
  failure toast now has a Show transfers link too.
