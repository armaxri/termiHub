### Fixed

- Remote agents: an agent's crash reports stay reachable after their one-time
  notice. A connected agent's menu and the command palette offer
  "Crash reports…", which lists that agent's reports in the crash report
  viewer. Each report is named by its local date and time, with the file name
  second and View report, as Settings lists local reports (#9170).
- Export diagnostics: every saved agent is accounted for. An agent that is not
  connected is named ("Not connected — its crash reports and logs can't be
  fetched") with Connect agent, and one that is reconnecting is listed as soon
  as it is back, so the Export diagnostics… of a rolled-back update reaches the
  agent's log. A listing that fails says why, with Retry, instead of looking
  like no agents. An agent's crash report in the export is named by date, with
  View report (#9170).
