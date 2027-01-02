### Fixed

- Shell menu: when termiHub can't look for shells, the menu now says
  "Couldn't look for shells", with the error and "Open the menu again to
  retry.", instead of "No other shells found". A detection that fails no
  longer offers Bash and Zsh as if they were installed. The "WSL distributions
  could not be read" row now says why, in the same words as the connection
  editor (#10269).
