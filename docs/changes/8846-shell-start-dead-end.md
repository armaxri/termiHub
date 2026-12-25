### Fixed

- Terminal: when a New terminal tab's shell stops right after it starts, the "Couldn't start
  the shell" strip now offers **Change default shell**, which opens Settings ▸ General at
  Default shell, instead of only a Restart that fails the same way (#8846).
- Terminal: a shell that ends with code 0 within two seconds of starting no longer closes its
  tab with only a Reopen toast. The tab stays open on the "Couldn't start the shell" strip,
  which says the program may not be an interactive shell (#8846).
