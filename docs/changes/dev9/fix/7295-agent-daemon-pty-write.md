### Fixed

- Remote agent sessions: pasting a large block of text into a program that
  echoes it (`cat`, an editor, a heredoc) no longer freezes the session for
  good. The agent's session process now writes your input on its own, so it
  keeps reading the program's output while the paste goes through (#7295).
