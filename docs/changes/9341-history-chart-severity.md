### Fixed

- Host monitoring: **View history** now shows severity. Usage charts draw faint lines at your
  warning and critical thresholds, the latest value is amber or red like the status bar and the
  host menu, and the "Amber from … · Red from …" legend sits under the span (#9341).
- Host monitoring: the history of a paused, stale, reconnecting or offline monitor no longer
  claims to be live. The dialog leads with the menu's state line, the charts turn grey, and the
  span and the axis end at the last reading's age instead of "now" (#9341).
- Host monitoring: **View history** spells a span one way, for example "Last 1 min 30 s" over an
  axis that starts "1 min 30 s ago", instead of "Last 1.5 min" over "1 min 30 s ago" (#9341).
