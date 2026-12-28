### Security

- OS keychain: the OS credential store is reached through the keyring 4 crates (#9902). On Linux
  the Secret Service connection no longer uses zbus 4, so a D-Bus message with an unknown header
  field can no longer cut termiHub off from the Secret Service (RUSTSEC-2026-0724). Credentials
  saved by earlier versions stay where they are and are read as before on macOS, Windows and
  Linux.
