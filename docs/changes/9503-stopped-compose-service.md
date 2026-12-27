### Fixed

- Docker: a Compose service whose containers are all stopped no longer fails as "Container not
  found" (#9503). The failure screen now says **Compose service not running** and offers
  **Start service and connect**, which starts the replica a connect would pick and opens the
  shell in it; a start the engine refuses shows the "Couldn't start the container" screen with
  its reply. In the connection editor's Compose service list, a stopped service carries the
  same **Stopped** chip as a stopped container, and picking one notes that termiHub offers to
  start it when you connect.
