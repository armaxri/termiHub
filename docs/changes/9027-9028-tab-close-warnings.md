### Fixed

- Tabs: closing a tab that another termiHub or window took over no longer
  warns that it ends the live session. The session keeps running where it is
  controlled, so the close asks nothing about it, and the bulk and window
  close dialogs no longer count it. The take-over notice's Close tab now asks
  exactly when the tab's close button does (#9027).
- Automations: closing a tab, panel or tab group while an automation runs in
  it now says so ("Closing “Bash 2” stops “Deploy” (step 2 of 5)"), and the
  close stops the run first. The run ends as stopped, with "You closed “Bash
  2”" in History, instead of reporting a failure, offering Run again for a
  tab that is gone and asking for attention. Moving the tab to another window
  stops the run the same way (#9028).
