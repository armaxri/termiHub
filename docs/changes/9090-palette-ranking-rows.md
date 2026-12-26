### Fixed

- Command palette: a name you typed the start of now comes before rows found only
  by what they are. Typing `re` lists the automation "Release" above remote agents,
  which match only the start of "remote agent". A whole kind word such as `tunnel`
  or `agent` still lists one row for each tunnel or agent (#9090).
- Command palette: commands that cannot run no longer fill the list because their
  letters are scattered through the query. Typing `night` shows the Nightly
  automations and not "Focus panel right". Typing "panel right" still finds them
  (#9090).
- Command palette: every row that cannot run (command, automation, broadcast or
  remote agent) says why in one place, as "Blocked · …" after the amber "no" sign
  the sidebar uses. An available command's description moved into the tooltip on
  its name, so it no longer looks like a reason or cuts the name short (#9091).
