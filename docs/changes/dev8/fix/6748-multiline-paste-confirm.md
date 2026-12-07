### Fixed

- A paste of several lines into a terminal whose program has bracketed paste off (serial consoles,
  telnet devices, plain `sh`) now asks first, because each line runs as a command as it arrives.
  The confirmation names the line count and the terminal, previews the first lines, and offers
  **Paste as one line**. Turn it off with "Don't ask again" or Settings ▸ Safety prompts ▸ "Ask
  before a multi-line paste" (#6748).
- The large-paste and broadcast paste confirmations now show the line count and a preview (#6748).
