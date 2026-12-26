### Fixed

- SSH sign-in questions (one-time code, 2FA, PAM): an empty answer no longer
  goes to the server. Continue is off until every field is answered, with the
  reason "Answer every field to continue." under the buttons, and Enter in an
  empty field does nothing. Before, a click or an early Enter sent the empty
  answer and spent one of the server's sign-in attempts, which can lock a 2FA
  account. A round that only shows the server's text, with no fields, can still
  continue (#9316).
