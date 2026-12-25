### Fixed

- Test connection in the SSH editor names the jump host a test failed at ("Jump host bastion:22
  refused the connection"), and **Go to** opens that hop's field instead of the target's (#8889).
- A successful SSH test says who signed in and through which jump host: "Signed in as ops on
  db:22 via bastion" (#8889).
