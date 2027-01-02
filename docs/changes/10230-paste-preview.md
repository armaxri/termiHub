### Fixed

- The paste confirmation shows the whole paste, up to 500 lines, in a numbered, scrolling
  preview. Before, it showed only the first 5 lines. Past 500 lines it says how many lines are
  not shown (#10230).
- A paste with control characters names the lines that hold them ("on lines 9 and 11"), marks
  those line numbers and opens the preview on the first one. Before, a control character below
  line 5 raised the warning but could not be seen (#10230).
