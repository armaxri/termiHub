### Fixed

- Connections filter: a match in the middle of a long name is now visible in
  a narrow sidebar. The name is cut before the matched word instead of
  around it, so `Production…datacenter` reads `Production…Frankfurt
datacenter` while "frankfurt" is filtered (#6847).
- Where the matched word and the name's end leave the name no room for its
  first letter and "…", the usual cut stays instead of a bare stub (#6847).
