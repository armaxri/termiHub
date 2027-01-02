### Changed

- Tabs: closing a tab attached to a background session closes it at once instead of opening a
  notice every time. A notice then says where the session keeps running ("“Nightly build” keeps
  running on Raspberry Pi") and offers **Reattach**, which opens a tab on the same running
  session, and **Show in sidebar**. **Reopen closed tab** reattaches it too, and says so when the
  session has stopped meanwhile (#10158).
- **Settings → Safety prompts → Ask before closing a background session tab** replaces the
  one-time notice switch and is off by default. When on, closing asks in the same dialog as every
  other tab close, with "Don't ask again". A value saved for the old notice is ignored.
