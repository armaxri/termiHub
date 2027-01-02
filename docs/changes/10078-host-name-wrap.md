### Fixed

- Network tools: at small window sizes the Traceroute, DNS lookup and Open
  ports tables now break a long host name or address only after a dot or
  colon, never inside a label such as "ae-12" or "net". Traceroute shows a
  router's address on its own line under its name. Copying still gives the
  plain name (#10078).
