### Fixed

- Agent setup: on a host termiHub builds no agent for (for example riscv64),
  the dialog no longer preselects the x86_64 build. Start setup stays disabled
  until you pick a local binary built for the host, or pick a build and confirm
  that it runs there. A warning names the detected processor (#6659).
- Agent setup: setup refuses a binary built for another processor than the
  detected one, whether downloaded or picked from disk, unless you confirmed
  the mismatch in the dialog (#6659).
