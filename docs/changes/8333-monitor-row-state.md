### Changed

- Network tools: a monitor that is down, stopped after a failed check or not
  started now says why under its sidebar row, with Edit… (and Start once it is
  stopped), the way a failed agent's row does. A monitor stopped after a
  failure reads "Stopped" beside the failure mark, a monitor stopped by you
  shows the stop square with "Stopped", and one that is down shows the failure
  mark alone, so the three no longer look alike (#8333).
- Network tools: the HTTP monitor form takes its interval and timeout in
  milliseconds, as every network tool does, with the value in words under each
  field ("= 30 s"). Saved monitors keep their timings. The description's hint
  now says it shows when you hover the monitor in the sidebar (#8341).
