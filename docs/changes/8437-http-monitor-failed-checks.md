### Changed

- The HTTP monitor's **Response time** chart marks a failed check that still got
  an answer (such as HTTP 503) with the failure octagon, and its legend names it
  **Failed check**, so a monitor that is down no longer looks healthy.
- **Recent checks** shows each result with the same icon-and-word state cell as
  Port check and Ping sweep: a check mark with **OK**, or the failure octagon with
  **Failed: 503** or the reason there was no response.
