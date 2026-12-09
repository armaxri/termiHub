### Fixed

- An import that goes through only in part now says so in one message: "Imported 9 of 12
  connections into Work", which connections couldn't be saved and why (behind "Details" when the
  list is long), with Show and Undo for the ones that were saved. Before, a failure naming only the
  first error showed beside a success message (#7197).
- The PuTTY and MobaXterm host-key import says "Couldn't import 1 host key" (not "1 host keys"),
  names each skipped key with its reason, and shows its result after the dialog has closed (#7197).
