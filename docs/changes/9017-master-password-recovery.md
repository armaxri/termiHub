### Fixed

- Saved passwords: a forgotten master password no longer ends in a dead end (#9017). After
  **Forgot master password?**, a waiting connect goes on and asks for its password, and the
  message offers **Set master password**, which opens the new setup in Settings ▸ Passwords
  (before, the page showed options for a store that did not exist and nothing could set it up).
  If you remember the old password later, **Restore passwords from before the reset…** in
  Settings ▸ Passwords adds the kept passwords to the ones saved now, after a preview. A password
  saved again since the reset is kept unless you choose to replace it, and the kept file is never
  renamed over the current one. A wrong master password now reads **Incorrect master password.**
  in the unlock dialog, biometric setup and Change master password alike.
