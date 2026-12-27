### Fixed

- Remote agent editor: the external connection files list now looks and
  behaves like the one in Settings > External files. It has the same
  sentence-case heading, shows "No external connection files configured."
  when empty, has a labelled "Add path" button and the same remove tooltip,
  and says "That file is already in the list." instead of silently dropping a
  duplicate path. Settings shows the same message when you pick a file that
  is already listed (#9679).
