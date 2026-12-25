### Changed

- Editor status bar: encoding, line endings and language are now menus that work alike and tick
  the current value (#8667). **Encoding** shows the encoding the file was read as and explains why
  reopening in another one, or saving a non-UTF-8 file as UTF-8, isn't offered. **Line endings**
  is a menu of **LF (Unix/macOS)** and **CRLF (Windows)** instead of a blind toggle, says what a
  save writes, and shows **Mixed** for a file that mixes both, with an offer to convert it. The
  **language** menu ticks the current language and offers **Always open \*.ext as …**, which
  adds the mapping to Settings ▸ Editor ▸ File type mappings.
