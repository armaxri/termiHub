### Fixed

- View processes: sorting by **MEM%** now lists the host's top 50 processes by memory. Before, the
  table only re-sorted the 50 busiest processes by CPU, so an idle memory hog, the usual culprit
  when a host runs out of memory, was missing. A line above the table states the cap ("Top 50
  processes by memory"), a **Search processes** box finds processes by name, user or PID across the whole
  host, and the rows no longer re-sort under the pointer or a focused row (#9208).
