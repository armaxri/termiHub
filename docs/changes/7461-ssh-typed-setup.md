### Fixed

- An SSH tab no longer types its own setup (your environment variables, the
  X11 display lines and shell integration) into a question your login shell
  asks at startup, such as the oh-my-zsh update prompt `[Y/n]`. That question
  used to take the setup's first character as its answer, so the setup was
  lost and a `y` could start the update. The tab now waits until you have
  answered and the prompt is up, then applies the setup as before. A login
  that is still loading after its welcome message is also given time to reach
  its prompt first.
