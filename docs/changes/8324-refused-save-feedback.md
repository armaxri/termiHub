### Fixed

- Connection editor: a field that is filled in but wrong is no longer listed as missing. A port of
  99999 now reads "Still needed: host · Fix: port" instead of "Still needed: port", and the link
  still goes to the field (#8324).
- Connection editor: a refused Save, Save and connect or Test no longer flashes the button's green
  success state. Only a save that happened shows success (#8325).
- Automation and schedule editors: a refused Save now says "Not saved. Still needed: …", the same
  as the connection editor, until the editor can save (#8327).
