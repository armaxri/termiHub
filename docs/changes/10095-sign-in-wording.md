### Changed

- SSH: a rejected sign-in now names only what the connection's method signs in with: the user name and password, the keys in your ssh-agent, the answers to the server's questions, or the key. This holds for the target and for each jump host, in the connection editor's Test line and in the connect screen (#10095).
- Connection editor: a failed Test that the server rejected is headed "Sign-in rejected", as on the connect screen, and a jump host's rejection reads "Sign-in rejected at hop 1 bastion:22" (#10095).
- Connection editor: a host key or certificate that was not accepted now says to confirm its fingerprint, then select "Test" to review it again, and to fix a wrong host or port right there (#10096).
- Connection editor: a remote agent's successful Test now reads "Signed in as ops on host:22. The agent is checked when you connect." (#10095).
- Jump hosts: a cleared hop address says "Address is required", matching the "Hop 1 address" label (#10097).
