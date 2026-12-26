### Fixed

- File transfers: a download over FTP, from a container, through an agent,
  or a copy on this computer now checks this computer's free space first, as
  SFTP downloads already do. One that can't fit fails at once as "disk full"
  with both sizes, instead of near the end (#9200).
- File transfers: removing a failed download that kept 100 MB or more to
  resume, or clearing finished rows that include one, asks first. A misclick
  no longer throws away a long download that Retry could finish (#9200).
