### Changed

- Services, Schedules, Automations, HTTP monitors, Plugins and background sessions: a failure
  (a service that did not start, a failed run, a monitor that is down, a broken plugin) shows a
  red crossed octagon, and a warning (a running service anyone may upload to, a run that did not
  happen, an overdue check, an automation that needs a look) keeps the amber triangle. The two no
  longer differ by colour alone (#8206).
