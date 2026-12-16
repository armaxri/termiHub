### Security

- Agent setup: a release build of termiHub no longer offers installing a
  "Branch build" of the agent, and refuses one if asked. Branch builds are not
  signed by termiHub, so only development builds offer them. "Use local file"
  stays, but now says the binary is not verified by termiHub and needs an
  explicit confirmation before it is installed (#7672).
