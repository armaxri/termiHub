### Fixed

- Connection editor: a dimmed Save and connect now says what is still needed
  ("Still needed: a name, host") before you click it (#6321).
- Local shell editor: the `${VAR}` hint now sits with the Starting directory
  and Initial command fields instead of under the Shell list (#6321).
- Command marks: the success/failure mark now covers every row of a prompt
  that wraps, such as PowerShell's long path prompt, so it sits beside the
  command too (#6321).
- Status bar: a PowerShell tab shows the same icon as its tab and sidebar
  entry (#6321).
- Local shells: the shell list offers only shells that are executable files,
  so a leftover directory or non-executable file is not offered (#6321).
