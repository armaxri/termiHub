### Changed

- Services: an offline agent's services sit under a proper group header — the agent's name,
  "Offline" and how many services it has — with one short line and Connect agent below it,
  instead of a paragraph that repeated the counts. Which ones wait and which may still run is
  in its tooltip (#6888).
- Services: a waiting row under an offline agent reads "Waiting for agent · until 14:32";
  the full explanation is in the tooltip of Don't start. Stop on a "Not reachable" row says
  that it stops the service when the agent connects (#6888).
