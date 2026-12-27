### Fixed

- Terminal: the visual bell no longer draws the active pane's frame (#9458). A bell in the
  terminal you are looking at now tints its surface briefly, so in a split a ringing pane no
  longer looks like it just took focus. When motion is reduced the tint holds still for a second
  and a **Bell** chip shows in the terminal's corner; in forced colours the chip shows instead.
  With screen-reader mode on, the shown terminal's bell is announced ("Bell"), at most once every
  30 seconds per tab.
- Broadcast: the toolbar's **Broadcasting** chip is now broadcast orange, like the tab badges,
  the panel ring and the status-bar item, instead of the accent blue of the automation run chip
  (#9459). The Solarized broadcast colours are adjusted slightly so the chip text keeps 4.5:1
  on its hover background.
