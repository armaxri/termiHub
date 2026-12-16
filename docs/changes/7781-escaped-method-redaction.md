### Security

- Agent: a file read or write whose method name is spelled with JSON escapes no longer gets its
  file contents into the agent's debug log. A request line that cannot be parsed is logged as its
  size only (#7781).
