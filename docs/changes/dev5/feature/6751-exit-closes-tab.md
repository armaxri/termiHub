### Added

- Ending a local, WSL or Docker shell with `exit` or Ctrl+D closes its tab, with
  a Reopen toast, also right after a failed or Ctrl+C'd command (#6992). A
  shell that fails, `exit 3`, a dropped connection and an SSH logout keep
  their tab. **Settings ▸ Safety prompts ▸ When a shell exits normally**
  can keep every tab open instead (#6751).
- **Ask before closing a live session** has a new choice, **Only when a program
  is running**, and it is the default: a shell sitting at its prompt closes
  without asking. A shell without shell integration still asks (#6751).

### Changed

- The close confirmation names the program that runs ("“make” is still running
  in “build”"), and closing a panel or tab group counts running programs apart
  from idle sessions (#6751).
