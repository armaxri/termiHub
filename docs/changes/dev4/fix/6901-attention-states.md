### Changed

- One way to say "needs attention": every update and problem mark uses the same amber
  (offered or waiting) or red (failed, security) dot, in the status bar, on the activity bar
  and on sidebar rows (#6901).
- Status bar: the plugins chip says "3 plugins · 1 update" when a plugin update waits. The agents
  chip says "2 agents · 1 update" with the amber dot, instead of an arrow icon. The Services
  chip shows a red dot for an error and an amber one for a service that is not reachable or
  waits (#6901).

### Added

- Activity bar: the Plugins button shows how many plugin updates wait (#6901).
- Activity bar: the gear button and its "Updates" item show a dot while an app update is
  available, downloading or ready to restart, so a hidden status bar no longer hides it (#6901).
- Command palette: "Review 1 plugin update" opens the Plugins view while an update waits (#6901).
