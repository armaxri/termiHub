### Changed

- Automations and Plugins: a row held back until something changes (an automation that cannot
  run, a plugin waiting for the native or frontend plugin switch or its trust step) shows the
  same amber "no" sign in both lists, and its tooltip and the plugin's status say **Blocked**
  first. A broken plugin keeps the red triangle, so it no longer differs from a waiting one by
  colour alone (#8200).
