### Added

- Command palette: each network tool has an entry (Ping host…, Traceroute…, Ping sweep…, Port
  check…, DNS lookup…, Wake-on-LAN…), found by its name or another one such as nslookup, dig,
  tracert, mtr or scan ports (#7089).
- A saved connection's Network tools menu adds DNS lookup, and an SSH connection's menu adds New
  tunnel…, which opens the tunnel editor with that connection chosen (#7089).

### Changed

- The port tool is called Port check everywhere: the Network tools view, menus, tab title, panel
  heading and run history (it was also called Scan ports, Port scan and Port scanner) (#7089).
- A network tool's Run on bar now sits below the tool's heading, the same in every tool (#7089).
- The README's usage guide says where network tools open from, what Run on does, and that results
  export and keep a history (#7089).
