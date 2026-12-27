### Added

<!-- system-test-gap: #9519 the badge needs a failed run in the real app; covered by ActivityBar vitest -->

- Activity bar: the Automations button now carries a count badge, like Connections, Services,
  Network tools and Plugins. It counts the runs that failed while you were elsewhere and the
  schedules that are on but blocked: red with the failure mark when a run failed, amber with the
  notice mark when schedules are only blocked. The button's name says it ("Automations, 1 run
  failed, 1 schedule blocked"). The failures go once the History was open, as its "N new
  failures" does; the badge also shows on "More views" when the button moved there (#9496).
