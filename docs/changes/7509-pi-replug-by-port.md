### Changed

- System tests: the Raspberry Pi product run unplugs the USB-serial adapter by
  disabling and enabling its hub port, which re-enumerates it like a pulled
  cable, instead of unbinding its USB driver. The unbind left the adapter's
  USB state stale and lost the first echo after the replug (#7509).
- The serial reopen output flush from #7535 is removed again: it had no
  effect on that loss.
