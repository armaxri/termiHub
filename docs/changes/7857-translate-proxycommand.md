### Changed

- The `~/.ssh/config` import now takes over the two common `ProxyCommand` forms instead of
  importing such hosts as direct connections (#7857). `ProxyCommand ssh -W %h:%p bastion` becomes
  a jump host through `bastion`, and `ProxyCommand nc -X 5 -x proxy:1080 %h %p` (also `-X 4`,
  `-X connect` and `ncat --proxy`) sets the connection's SOCKS or HTTP proxy. These hosts start
  selected, without a warning, and their row shows the route. Other `ProxyCommand`s are still
  listed and held back as before.
