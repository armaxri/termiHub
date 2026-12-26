### Fixed

- Closing: when Save on an editor row of a close dialog stops to ask (the file changed on disk, or
  the save needs the sudo password), the close dialog steps aside, so only the editor's question
  shows. Once it is answered the close dialog comes back, and the row shows the answer: it leaves
  the list when the file was written, or says why it was not. "Save all and close" goes on by
  itself after a written answer, with no second Save (#9254).
