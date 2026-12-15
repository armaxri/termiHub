### Security

- Plugins (Windows): a junction swapped into a subfolder of a plugin's declared folder no longer
  lets a plugin write create an empty file outside that folder. termiHub now opens the path one
  folder at a time and refuses any junction or symbolic link on the way (#7684).
