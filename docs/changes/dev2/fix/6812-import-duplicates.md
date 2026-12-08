### Fixed

- Import: importing from PuTTY or MobaXterm again no longer adds "Lab router (2)" copies.
  Sessions already in the target folder (same name, or the same user, host, port and jump
  chain) are marked "Already in this folder, skipped" and start unticked; tick one, or use
  "Import them again as copies", to import a copy anyway. All importers share this rule (#6812).
- Import: the result names the folder the connections went into ("Imported 12 connections into
  Work / Lab") and offers Show, which reveals them in the Connections view, and Undo, which
  removes exactly the imported connections, their stored credentials and the folders the import
  created, with its own Undo for 10 seconds (#6812).
