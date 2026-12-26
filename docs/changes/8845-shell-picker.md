<!-- system-test-gap: #8874 no real-app test opens a picked shell or a WSL default yet -->

### Added

- New terminal can open any installed shell, not only the default (#8845). The **▾** beside the
  toolbar's **+**, the new **New ▾ → New terminal** entry in the Connections sidebar and one
  command palette entry per shell (such as **New terminal: Fish**) all list the same shells: the
  detected ones, then on Windows each WSL distribution (`WSL: Ubuntu`), with the default marked. A
  WSL distribution opens as a WSL tab. When the WSL distributions cannot be read, the menus say so.
- Settings → General → Default shell offers the WSL distributions, so New terminal can open your
  everyday distribution as a WSL tab. A saved distribution that is no longer installed shows as
  "(not found)".
