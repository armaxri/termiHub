### Fixed

- Recent notifications: a past notification keeps what its toast had. Its
  Details stay behind the same "Details" disclosure instead of being spread
  into the text, and its link ("Show", "Show output") and second button are
  kept (#9109).
- Recent notifications: lasting next steps such as "Restart to update", Retry
  and Show stay usable until pressed. Before, a success or info button vanished
  about 10 seconds after its toast went (#9109).
- Recent notifications: an Undo or Reopen whose moment has passed now reads
  "Undo no longer available" instead of silently losing its button (#9109).
- Recent notifications: the same notification raised again shows as one row,
  moved to the top and marked "×3", so repeats no longer push older entries
  out (#9109).
