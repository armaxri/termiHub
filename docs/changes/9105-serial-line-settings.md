### Changed

- Serial: data bits, parity, stop bits and flow control now sit in a collapsed **Line settings**
  group under the port and baud rate (#9105). Its header shows the current framing, such as
  "8-N-1, no flow control (the usual setting)". Saved serial connections load and connect
  unchanged.
- Connection editor: a select that always holds a value no longer shows the required asterisk,
  and the choice help under Parity, Flow control and Security reads "More about parity" instead
  of "More about None".
- Serial: the custom baud rate box has its own label, "Custom baud rate (bit/s)".
