### Fixed

- File transfers: copying, uploading, downloading or pasting a folder onto a
  folder of the same name now asks "Merge into …?" with a **Merge** button,
  and says that only files with the same name inside are replaced while other
  files stay. It used to ask "Replace it?" although every folder copy merges.
  The batch question names folders apart: "Merge them", or "Replace files,
  merge folders" when files and folders both exist (#9132).
