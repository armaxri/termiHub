### Changed

- A plugin crash looks like a failure everywhere. The strip over a plugin tab
  whose plugin crashed, stopped responding, ran out of memory or sent invalid
  data shows the failure octagon in red instead of the crossed monitor, which
  means "taken over by another termiHub". The tab shows the same octagon, the
  failed mark. In Settings ▸ Plugins a plugin switched off after crashes reads
  **Crashed** in red, with the octagon on its page's banner, instead of the
  warning colour and triangle (#8286).
