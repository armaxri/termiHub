### Changed

- HTTP monitor: the page's form is always a "New monitor" draft with one "Save and start" at its
  foot. After a save it empties and says what was saved; a saved monitor is started, stopped and
  deleted from its own entry, and the shown monitor's Stop sits with its checks (#6341).
- HTTP monitor: the URL field has a row of its own, so a full URL is no longer cut (#6341).
- HTTP monitor: before a check has a response time, the chart says "No checks yet" (or "No
  successful checks yet") instead of drawing an empty axis (#6341).
