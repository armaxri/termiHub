### Changed

- SSH host keys: when `known_hosts` trusts a certificate authority for a host
  (`@cert-authority`), the host-key prompt now says that the host's
  administrator uses SSH host certificates, which termiHub does not check yet,
  and asks you to compare the fingerprint (#7769).
