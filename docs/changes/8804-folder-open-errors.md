### Fixed

- When a folder can't be opened, the message names that folder ("Couldn't open “secret”: you don't
  have permission.") instead of "this folder", which read as the folder still on screen (#8804).
- A local folder that can't be opened is worded plainly, as on a remote host; the system's own words
  such as "os error 13" follow as the detail only (#8804).
- When Retry can't help (no permission, the folder is gone), the main action is now **Stay in
  “folder”**, which keeps the folder you were in. Retry is still there as the second button (#8804).
