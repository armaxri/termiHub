### Security

- Terminal: hyperlinks that programs print with OSC 8 now open through the same safe path as
  plain URLs (#7759). Only `http` and `https` targets open, in your browser, never in a termiHub
  window. Hovering such a link shows its real target, and when the link text differs from the
  target, termiHub asks first and shows both. Before, these links used a generic browser
  confirmation and, depending on the platform, opened nothing.
