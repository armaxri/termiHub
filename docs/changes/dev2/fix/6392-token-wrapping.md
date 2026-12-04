### Fixed

- Sidebars and plugins: long paths, hosts and URLs no longer break at an arbitrary letter. They
  wrap only after `/ \ - _ . : @` in service names and reasons, agent reasons, automation lines and
  history details, HTTP monitors, plugin descriptions, a plugin's declared folders and its package
  name. An agent's "Could not reach …" keeps the host on one line (shortened with "…", whole in a
  tooltip), and a plugin's wrapped folders are indented under their first line (#6392).
