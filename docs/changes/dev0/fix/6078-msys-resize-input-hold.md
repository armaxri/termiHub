### Fixed

- Local shells on Windows: Git Bash, MSYS2 and Cygwin shells no longer lose
  the first key typed after the terminal was resized. termiHub now holds the
  input for 30 ms after a resize and sends a harmless key-up first, which the
  shell's runtime swallows instead of your key (#6078).
