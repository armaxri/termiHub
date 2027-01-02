### Fixed

- An interrupted copy of several items in the transfer view now leads with Stop, and says the rest
  will likely fail, when the cause concerns the destination (a read-only folder, a full disk, a
  missing folder). A per-item failure still leads with Continue.
- The summary after a copy that stopped or skipped items offers Try again, which copies exactly the
  failed and untried items to the same folder, through the same conflict questions.
