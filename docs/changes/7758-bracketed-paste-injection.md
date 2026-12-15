### Security

- Terminal paste: text that holds a bracketed-paste end marker (`ESC[201~`) can no
  longer end paste mode early and run the lines after it as commands. termiHub now
  removes paste markers and ESC bytes before it brackets a paste, as other terminals
  do (#7758).
- Terminal paste: a paste holding control characters (ESC, `^C`, `^D`, …) now asks
  first, even with bracketed paste on. The preview shows them as `␛`, `^C` and so on,
  and **Paste without control characters** pastes the text without them (#7758).
