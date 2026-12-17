### Security

- Agent setup uploads exactly the bytes it verified: it reads the agent binary once, checks its
  checksum and signature, and uploads those bytes, so a file replaced after the check is never
  installed (#7776).
- "Use local file" checks a `.sig` signature next to the file: a valid termiHub signature shows
  the file as verified, with no "not verified" confirmation, and a signature that does not verify
  refuses the file (#7776).
- An agent installed from a binary termiHub could not verify shows an **Unverified** badge on its
  row until a verified setup or update replaces it (#7776).
