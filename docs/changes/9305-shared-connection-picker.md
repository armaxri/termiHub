### Changed

- Automations and schedules: the connections a trigger (On connect, On
  disconnect, On output match) or a schedule runs on are now chosen in one
  shared picker instead of a flat list of every connection. It has a search
  (name, description, host or folder name), groups the connections under
  their folders in the Connections sidebar's order with an "all in this
  folder" box, names the chosen connections above the list, and keeps the
  list to a bounded height with its own scroll. Deleted connections are still
  named with Remove, and a line says that connections on remote agents can't
  be chosen here. The workspace editor's "Add connection" picker searches and
  groups the same way, labelling nested folders with their whole path
  (#9305).
