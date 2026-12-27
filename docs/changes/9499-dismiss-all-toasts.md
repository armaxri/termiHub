### Added

- Notifications: "Dismiss all" clears the toast stack in one step, for example after a
  network drop leaves several failures behind "+N more". It sits on the "+N more" row,
  and on a stack of two or more toasts it shows when you point at or tab into the
  stack. The command palette has "Dismiss all notifications", which you can bind to
  a key in Settings. Loading toasts stay. Every dismissed toast stays in Recent
  notifications with its buttons (#9499).

<!-- system-test-gap: #9512 a real-app bridge test of Dismiss all; covered by vitest and the toast stack visual check -->
