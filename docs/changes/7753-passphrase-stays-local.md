### Security

- SSH: a private-key passphrase is never sent to a server (#7753). When a server accepts the key
  only as a first step and then asks "Password:", termiHub now asks you for the account password
  instead of answering with the key passphrase. A scheduled (unattended) connect stops with
  "interaction required". This also applies to jump hosts.
