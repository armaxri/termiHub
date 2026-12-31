### Fixed

- Names cut in their middle keep a readable start and their "…" in narrow labels (#9979). A
  name whose last words are short, such as `build-primary-eu-west`, now gives up those words one
  at a time as the label narrows (`build…eu-west`, then `buil…west`) instead of squeezing its
  start to a sliver of one letter with no "…" (`tprimary-eu-west`). A label too narrow even for
  that shows "…" before the end, never a clipped letter. The tooltip still names it in full.
