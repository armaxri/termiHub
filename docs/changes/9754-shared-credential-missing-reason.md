### Fixed

- Connecting with a shared credential that was deleted, holds the other kind
  of secret, or has no saved password no longer opens a bare password prompt.
  The prompt now says why it asks and offers the fix: **Edit connection** (or
  **Edit remote agent**) on its Password source, or **Open shared credentials**
  in Settings ▸ Passwords. This works for saved connections and remote agents
  (#9754).
