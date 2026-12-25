### Changed

- SSH one-time code / 2FA dialog: the server's own name and instructions now
  appear in a quoted block under "The server says:", so a server cannot word
  its text to look like termiHub asking. The dialog names the connection and
  how many more prompts are waiting, as the password prompt does (#8843).

### Fixed

- SSH one-time code / 2FA dialog: after a rejected code it now says "That
  answer was not accepted. Try again." instead of looking like a new prompt,
  and a new question shows its step. Enter in the password field of a
  password + code round moves to the code field instead of sending an empty
  code (#8843).
