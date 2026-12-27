### Added

- WSL and Docker connections have an optional **User** setting: who the shell runs as
  (`wsl -u`, `docker exec --user`) (#9507). Blank keeps the distribution's or image's
  default user. A Docker user can be a name or UID with an optional group (`1000:1000`); a
  new container runs as that user too. A user the distribution or container does not have
  fails with "Couldn't start the shell" and a hint that names the user.

<!-- system-test-gap: #9528 needs a running container or a WSL distribution; covered by unit tests of the user check, the engine error mapping and the failure hints -->
