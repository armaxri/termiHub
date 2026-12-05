### Fixed

- Names that share their start, such as two plugins or tab groups named
  "Kubernetes exec for the Frankfurt production cluster" and "… staging
  cluster", now each keep the word they differ by when cut
  ("Kube…production cluster") instead of one losing it (#6452).
- Tab group chips that do not fit the toolbar shorten their names further,
  and a chip that still runs past the edge fades out there instead of being
  clipped mid-word (#6452).
