### Security

- Session transcripts are now private to your user account on macOS and Linux (#7761). termiHub
  creates transcript files owner-only (`0600`) and their folders owner-only (`0700`), and an
  existing `sessions` folder left readable by other users is tightened when logging starts. A
  transcript file you created yourself keeps its permissions. On Windows transcripts keep the
  access rules of your user profile folder.
