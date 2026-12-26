### Fixed

- Automations: a row that cannot run, whose last run failed, or that needs a look (imported in
  part, a deleted automation in a step) now says why under it, without hovering, with the step
  that fixes it as a button, as services, agents and plugins do (#9304). A blocked row offers
  **Open settings** (or **Edit** for a step it cannot run); a failed row offers **Run again…** or
  **Edit step N**, the same choice as its toast, and **History**. The row's menu lists the same
  steps first.
