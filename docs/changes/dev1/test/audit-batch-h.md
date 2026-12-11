### Fixed

- Windows: a window snapped to a screen half, or sitting on the taskbar, comes back exactly where it was after a restart. It used to return about 8 px inwards and a little shorter each time (#7329).
- A maximized window keeps the size it had before it was maximized: un-maximizing it after a restart gives that size back instead of a screen-sized window (#7329).
- Long sessions no longer grow slowly with every tab that was ever opened: the last monitoring values of closed connections, and small per-tab and per-session notes (the last search, "already asked" markers), are dropped once the tab is gone (#7329).
