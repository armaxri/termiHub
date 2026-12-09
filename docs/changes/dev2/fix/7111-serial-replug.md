### Changed

- An unplugged serial device no longer uses up the reconnect attempts. The tab says "Waiting for
  ttyUSB0 — plug it in" with **Stop reconnecting**, checks for the device every second and reopens
  it within about a second of it coming back, however long it was gone. It used to notice a replug
  up to 30 s late and give up after about 3 minutes. Only a real open error on a present port (busy,
  no permission) still counts toward the attempt limit. Agent-hosted serial tabs behave the same
  (agent protocol 0.53.0) (#7111).
