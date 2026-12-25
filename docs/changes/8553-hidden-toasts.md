### Fixed

- Notifications: a failure is no longer hidden silently when more toasts arrive
  than the stack shows. A newer success or info toast is held back instead of
  pushing a failure or warning out of view, and while toasts are still out of
  view a "+N more" row under the stack says how many (and how many failed) and
  opens Recent notifications. The status bar bell now also counts failures held
  out of view while termiHub is in front, in the failure colour (#8553).
