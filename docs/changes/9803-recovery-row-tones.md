### Fixed

- The configuration recovery dialog draws each file's row in the tone of what
  happened to it: a file reset to defaults or a failed backup restore is a red
  failure row under the failure heading, a repaired or newer file stays a yellow
  warning. When every file had the same outcome, the dialog says it once in the
  lead and each row shows only the file, its backup and the technical details
  (#9803).
