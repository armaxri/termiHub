### Fixed

- Updates: a failed update check now says so in place under "Latest version",
  with "Check now" right below and the technical reason under "Details",
  instead of hiding the reason in a hover tooltip (#6898).
- Updates: a downloaded update whose signature does not verify now reads
  "The downloaded update failed its signature check and was discarded.
  Nothing was installed." and points to the downloads page. It is no longer
  worded like a network error, and termiHub does not offer to download or
  install that file again (#6898).
- Updates: every in-app update failure (dropped download, unreadable update
  information, a different version than the one shown, install or restart
  problems) gets one plain sentence and one next step, without the doubled
  "Could not download… The update download failed" text. Only a dropped
  download offers "Retry". The last failure stays visible in the update popup
  and in Settings ▸ Updates (#6898).
- Updates: "Skip this version" and the automatic-check switch now show an
  error when the choice cannot be saved, instead of failing silently (#6898).
- Update popup: "What's new" uses a notes icon instead of the refresh icon
  (#6898).
