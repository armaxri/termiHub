### Changed

- Transfers: a row's own **Cancel**, and a folder row's, now ask first when the cancel would throw
  away real work (#9742), as **Cancel all** does: 100 MB or more already copied, or an in-place
  upload that may be left partly written on the server. The question names the file or folder and
  says how much is discarded. **Keep transferring** is the default, and **Pause instead** pauses
  the transfer so every byte is kept. A transfer that has copied little is still cancelled at
  once. Cancel all offers **Pause instead** too. The Transfers panel, Open connections and the
  remote desktop's Files popover ask the same question.
