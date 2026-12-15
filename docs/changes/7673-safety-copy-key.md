### Security

- Backup restore: with a master password, the safety copy that a restore saves first is now
  protected by your master password. Before, its key was kept in the system keychain, so for up
  to 30 days the overwritten passwords could be read without the master password. Computers
  without a system keychain (such as Linux without a Secret Service) can now restore with a
  safety copy. Safety copies saved before this change can still be undone.
