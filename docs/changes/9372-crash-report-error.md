### Fixed

- Crash screens (#9372): **Report a problem…** opened from a crash screen now includes the
  crash's error message and the top of its stack, redacted like every other export. The
  report shows it in step 1 and prefills it as "What happened?" in the issue form.
- Window crash screen (#9372): **Export diagnostics…** now shows the same file review as
  everywhere else before it saves, so the report's promise that you can check every file
  holds on this path too.
