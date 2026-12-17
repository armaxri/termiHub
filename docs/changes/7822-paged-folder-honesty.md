### Fixed

- File browser: in a folder that is only partly loaded (more than 50,000 entries), a filter
  with no match now says "No match in the first 50,000 entries" and offers **Load more**,
  instead of "No files match the filter". The footer counts the filter's matches in the loaded
  entries, names how many of them are hidden, and says that sort and filter cover only the
  loaded entries. A page that fails to load shows as an error with **Retry** (#7822).
