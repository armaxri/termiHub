### Fixed

- Find in terminal: the match you are on now has its own solid fill and outline,
  with readable text, in every theme. Before, it looked exactly like a text
  selection and was weaker than the other matches. The other matches are drawn
  more quietly, and their text stays readable too (#8493).
- Find in terminal: turning Match case or Match whole word on or off keeps you on
  the current match while it still matches, instead of skipping to the next one
  (#8493).
- Find in terminal: Previous and Next are off when there is nothing to go to (an
  empty field, an invalid pattern or no results), and their tooltip says why
  (#8493).
