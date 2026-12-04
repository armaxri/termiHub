### Fixed

- Long names are now cut the same way everywhere: connections, folders, agents,
  agent sessions, workspaces, automations, HTTP monitors and the file browser's
  host lose their middle (`Production databa…datacenter`), so the end that tells
  similar names apart stays visible. Descriptions are still cut at their end; a
  service's description now takes up to two lines before it is cut (#6413).
- A cut name now ends at a whole word or segment on both sides of the "…"
  (`api.staging…/readiness`), never with a space before it, and always keeps at
  least its first word. A running or failed automation shows "Running" or
  "Failed" on the line under its name, so the name keeps its room. The "New tab
  group" button shortens its words with "…" in a narrow window instead of
  clipping them (#6413).
- In a narrow sidebar an agent's long name takes a second line rather than
  shrinking to a few letters, a failed automation says "Failed" under its name,
  and a row's description wraps to two lines before it is cut (#6413).
