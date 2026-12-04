### Fixed

- Status bar: in a narrow window no item is pushed off the bar any more. Less important items
  first show as their icon only (the tooltip keeps the full text), then move into a "+N" button
  whose popover lists them whole, each still clickable; they come back as the window widens
  (#6390).
- Status bar: a long monitored host or SSH target ends in an ellipsis, with the full name on hover
  (#6390).
