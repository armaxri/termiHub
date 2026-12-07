### Changed

- Automations: opening History or Schedules no longer squeezes the automation list; the two share the sidebar, and a list of four or more keeps three and a half rows in view (#6700).
- Automations: History rows say how a run started first ("by you", "from palette"), then its time and outcome; "Clear all…" is quieter than the section title (#6700).
- Command palette: an automation's row leads with its name and ends with "Run in <terminal>", with no step count (#6700).
- Automation editor: with triggers, "When it runs" starts with the triggers' switch and one line saying what it does (#6700).

### Fixed

- Automations: the row just saved from the editor is tinted again, with a wash lighter than the selection's (#6700).
- Automation editor: "Save and run" cuts a long terminal name in its middle, so the end that tells terminals apart stays, and for an output-match trigger it runs in the watched terminal (#6700).
