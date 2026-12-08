### Changed

- Network tool tabs name what they ran against: after a run, a tab reads "Ping: db1.example.com",
  "Port scan: 192.168.1.0/24" or "DNS: example.com (MX)" instead of just the tool's name, and
  a long host is shortened at a dot like other tab titles (#6832).
- A network tool quick action focuses that tool's open tab while it is still empty, instead of
  opening another empty tab. A tab that has run or holds typed input is kept, and a new tab
  opens beside it (#6832).
