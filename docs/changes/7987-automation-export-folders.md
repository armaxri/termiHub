### Added

- Exporting automations keeps their folders. Each automation is written with its folder's
  path, and **Export all** also lists every folder, the empty ones included. Importing the file
  puts each automation back into the folder of that path: folders that already exist with
  the same name in the same place are used, the others are created. The import summary says
  which folder each automation went into. A replaced automation stays where it was, and files
  from older versions import at the top level (#7987).

<!-- system-test: tests/system/tests/test_automation_export_folders.py -->
