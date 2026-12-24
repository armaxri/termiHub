### Changed

- Remote desktop: the drop overlay's words now sit on a solid card in the middle of the dashed drop
  zone, so they stay readable over a bright remote desktop in every theme. A file host that is not
  the desktop host is marked with the warning triangle (#8479).
- Remote desktop: **Upload to folder…** draws its folders like the File Browser's rows, with the
  File Browser's **Go up one folder** glyph. A folder that cannot be listed shows the File Browser's
  failure block, with a plain sentence and **Retry**. **Choose files…** stays off until the folder
  has listed, and a typed folder is checked before you pick files (#8479).
- Remote desktop: the **Files** popover states that name clashes keep both files. Unlike the File
  Browser, a remote desktop upload does not ask about clashes (#8479).
