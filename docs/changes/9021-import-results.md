### Fixed

- Connection import: a host key the import skipped is named by its type,
  host and port, as in the preview ("ED25519 key of 203.0.113.5:22"),
  instead of its internal registry name (#9021).
- Connection import: when only some connections could be saved, the result
  offers "Retry N" as its main button, which imports only the connections
  that failed into the same folders. Undo stays beside it and Show moves to
  the link under the description (#9021).
