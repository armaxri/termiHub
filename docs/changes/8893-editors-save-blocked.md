### Fixed

- Tunnel, file server and workspace editors: when the form cannot be saved yet, the Unsaved
  changes dialog now says what is still needed, with a link to each field, and shows Save and
  close as unavailable, as the connection editor does (#8893). Picking Save and close or a field
  link closes the dialog and takes you to the field, instead of hiding Save and close or showing
  an error toast.
