### Added

- Folders: every foldered list's folder menu now makes a new item inside that folder, as a
  Connections folder's **New connection** does. A Services folder has **New tunnel ▸** or
  **New file server ▸**, with the same kinds as the toolbar's New menu for its group. An
  Automations folder has **New automation**, and a Workspaces folder has **Save current
  layout here**. The saved tunnel, file server, automation or workspace goes into that
  folder, so there is no need to drag it in afterwards (#9823).

<!-- system-test: tests/system/tests/test_services_order_folders.py -->
