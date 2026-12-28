### Changed

- File browser and transfer view: the "Some items already exist" question for several uploaded or
  copied files now warns when the server can only replace files in place: "This server can't
  replace files in one step. If the copy stops, the files it was replacing are left partly
  written." Before, only the one-file and "Choose for each item" prompts said so (#9741).
- Every conflict question now shows that warning in the same warning box as other dialogs, with a
  warning icon, instead of plain amber text, and words it like the transfer's Cancel and failed
  notes (#9741).
