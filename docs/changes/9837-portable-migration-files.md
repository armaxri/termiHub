### Fixed

- Settings ▸ Portable mode ▸ Config migration now copies every data file termiHub keeps, not
  six of them: automations, schedules, shared credentials, trusted SSH and RDP hosts, Wake-on-LAN
  devices, HTTP monitors, file browser bookmarks and the rest travel with your connections and
  settings (#9837). Export no longer marks files already in the destination as "not found";
  they are offered and marked "will be replaced".
- Import from a folder no longer overwrites the running app's data without asking. It names
  what it replaces, saves a copy of your current data first, and restarts termiHub so the
  imported data is loaded instead of being written over. Like a backup restore, it keeps this
  computer's credential storage choice and permissions, and schedules, triggers, tunnels and
  file servers arrive switched off.
- The data-location row on Backup & restore and Portable mode lists every kind of data
  termiHub keeps, with the ones not created yet on one line.
