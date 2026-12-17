### Fixed

- The `~/.ssh/config` import explains `ProxyCommand` hosts (#7820). The bulk preview says
  under its summary why such hosts are not selected, **Select all** leaves them out (a host
  you ticked yourself stays ticked), and the summary counts the ticked ones that will connect
  directly. **Fill from ~/.ssh/config…** marks such a host "Connects directly" and asks
  before taking it. Screen readers now read each host's warnings with its checkbox or button.
