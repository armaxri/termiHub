### Fixed

- File browser: **Download…** on one file now works like it does on several. It
  asks for a folder (titled "Download “report.pdf” to…") instead of opening the
  system's "Save file as…" dialog. If the folder already holds that name,
  termiHub asks Skip / Keep both / Replace and shows both files' size and date,
  where the system's replace sheet had no Keep both. **Save a copy…** on one
  local file works the same way (#9407).
- Download pickers now open in the folder the last download went to, instead of
  wherever the system last was. This includes the editor's **Download** for a
  binary file (#9407).
