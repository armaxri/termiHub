### Fixed

- Remote-desktop failures that used to read as a bare "Connection failed" now
  say what went wrong and what to do next:
  - Rejecting an RDP server certificate shows "You rejected the certificate"
    with a **Review certificate** action that re-opens the prompt, like a
    rejected SSH host key, instead of Retry.
  - A certificate prompt left unanswered ends as "Timed out".
  - A missing or damaged RDP helper shows "termiHub's RDP component is missing
    or damaged" and asks you to reinstall termiHub. The build instructions
    meant for developers stay under Details, and there is no Retry.
  - A failed TLS handshake (an RDP TLS upgrade, or a VNC VeNCrypt certificate
    the configured CA does not accept) shows "The secure connection could not
    be set up" and points at the connection's TLS or security settings.
  - A VNC server that offers no supported security type says which ones to
    enable on the server.
  - A VeNCrypt sign-in the server rejects now asks for the password like any
    other rejected VNC sign-in.
