### Fixed

- Workspaces: the workspace editor's layout now shows what each tab opens (#8544). A tab carries
  its connection type's or its kind's glyph (a file tab the editor glyph) and its connection's
  name. A tab whose connection was deleted shows the broken-link mark, and a tab of an imported
  workspace that still needs confirming shows the Blocked mark.
- Workspaces: Cancel and Save stay at the bottom of the workspace editor while its fields
  scroll, so they are on screen in an 800x600 window too, as in the connection and service
  editors.
- Workspaces: split containers in the layout read "Side by side" and "Stacked" instead of
  "HORIZONTAL" and "VERTICAL". Remove panel has its own glyph and says it removes the panel's
  tabs, a stacked panel grows to show all its tabs, and the font field no longer repeats the
  inherited font below the select.
