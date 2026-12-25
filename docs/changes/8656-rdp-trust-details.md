### Changed

- Remote desktop: termiHub now records when you trusted each RDP server
  certificate, and its subject when the server sends one, beside the trusted
  certificates. Forgetting a certificate or a host drops its details, and
  backup and restore carry them with the trusted certificates. Certificates
  trusted before this change keep working and simply have no details (#8656).
