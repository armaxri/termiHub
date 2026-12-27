# Serial Port Setup

## Platform Setup

**macOS** — Devices appear under `/dev/tty.*`:

| Device                | Path                       |
| --------------------- | -------------------------- |
| USB-to-serial adapter | `/dev/tty.usbserial-*`     |
| FTDI adapter          | `/dev/tty.usbserial-FTDI*` |
| CH340 adapter         | `/dev/tty.wchusbserial*`   |
| Arduino               | `/dev/tty.usbmodem*`       |

Most USB-to-serial adapters work out of the box. If not, download drivers from the chipset manufacturer (FTDI, CH340, CP210x). Run `ls /dev/tty.*` to list devices.

**Linux** — Devices appear under `/dev/ttyUSB*` or `/dev/ttyACM*`:

| Device                | Path           |
| --------------------- | -------------- |
| USB-to-serial adapter | `/dev/ttyUSB0` |
| Arduino / ACM device  | `/dev/ttyACM0` |
| Built-in serial port  | `/dev/ttyS0`   |

Add your user to the `dialout` group for serial port access:

```bash
sudo usermod -a -G dialout $USER
# Log out and back in for the change to take effect
```

**Windows** — Devices appear as COM ports (e.g., `COM3`). Find them in Device Manager > Ports (COM & LPT). Drivers are usually installed automatically via Windows Update.

## Configuration Parameters

| Parameter      | Options                                                   | Default | Description                                             |
| -------------- | --------------------------------------------------------- | ------- | ------------------------------------------------------- |
| Port           | Auto-detected or manual                                   | —       | Serial port path                                        |
| Baud rate      | 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600 | 9600    | Data transfer speed (bits/second)                       |
| Data bits      | 5, 6, 7, 8                                                | 8       | Number of data bits per frame                           |
| Stop bits      | 1, 2                                                      | 1       | Number of stop bits per frame                           |
| Parity         | None, Odd, Even                                           | None    | Error-checking method                                   |
| Flow control   | None, Hardware (RTS/CTS), Software (XON/XOFF)             | None    | Data flow regulation                                    |
| Auto-reconnect | On, Off                                                   | On      | Reopen the port after the device comes back (see below) |

Port and baud rate sit under **Connection** and **Local echo** under **Serial options**. Data bits,
parity, stop bits and flow control sit in the collapsed **Line settings** group. Its header shows
the current setting, for example "8-N-1, no flow control (the usual setting)", so most connections
never need to open it. Auto-reconnect sits in the collapsed **Advanced** group.

**On a remote agent:** a connected agent's menu has **New serial session ▸**, listing every port
the agent's host reports (rescanned while the menu is open). A port opens a session at once, in a
tab named after the agent and the port, for example "pi · ttyUSB0". **Other…** opens the agent's
new connection editor on the Serial type with the port filled in, to set the baud rate and line
settings. With no port found the item stays, greyed out, and says why.

**Common configurations:** Most embedded devices (Arduino, ESP32, STM32) use 115200/8/1/None/None. Legacy devices typically use 9600/8/1/None/None.

## Auto-Reconnect

When a serial port disappears — a USB adapter is unplugged or re-enumerates — the tab stays open and termiHub reopens the port when it comes back, like Tera Term's COM-port auto-reconnect. Auto-reconnect is **on by default** for serial connections; switch it off per connection.

- While the port is gone, the reconnect strip at the top of the tab shows the countdown and attempt number. termiHub checks for the port with a growing pause (up to 10 attempts, pauses of at most 30 s, about 3 minutes in all) and then shows **Connection failed** with **Retry**.
- Click **Stop reconnecting** on the strip to stop retrying. The tab then shows the manual reconnect prompt.
- The port is reopened with the saved line settings (baud rate, data bits, stop bits, parity, flow control).
- Only the port you configured is reopened. For a USB adapter, termiHub also remembers the USB identity of the adapter (vendor, product and serial number). A different adapter that shows up under the same name is not opened: termiHub keeps waiting for the original, and if it gives up, the **Connection failed** notice names the other device. If the same adapter comes back under a new name (for example `/dev/ttyUSB1` instead of `/dev/ttyUSB0`, or `COM7` instead of `COM3`) and it reports a serial number, termiHub follows it to the new name. This works on Linux, macOS and Windows. Two adapters of the same model without a serial number cannot be told apart. A port that is not a USB adapter is matched by its name only.
- A serial connection hosted on a remote agent reconnects too. The agent reopens the port on its own host, in the same session, with the same rules: the same countdown and attempts, only the configured adapter, and a rename followed only on a matching serial number. **Stop reconnecting** stops the agent from retrying and closes the session. This needs an up-to-date agent (protocol 0.37.0 or later); with an older agent the session ends when the port drops, as before.

## Line Control: Break, DTR and RTS

A connected serial tab has a serial section in the terminal **…** menu and in the terminal's right-click menu. The same actions are in the command palette (they show only while a serial tab is active) and can be given a key in **Settings → Keyboard**; none has a key by default, so every key you type still reaches the device.

| Action                      | What it does                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Send break**              | Holds the line in the BREAK condition for 300 ms. Use it for Linux Magic SysRq, Cisco/Juniper ROMMON and some bootloader interrupts. |
| **Assert DTR**              | Raises or drops DTR. The tick shows the level termiHub set; a newly opened port starts with DTR and RTS raised.                      |
| **Assert RTS**              | Raises or drops RTS. Disabled while the connection uses hardware (RTS/CTS) flow control, because the flow control drives RTS then.   |
| **Pulse DTR (reset board)** | Flips DTR for 100 ms and puts it back, which resets boards whose reset is wired to DTR (Arduino, many ESP32 boards).                 |

Each action writes a dimmed marker into the scrollback, such as `— break sent 12:04:31 —`, in the same style as the disconnect markers. Line control works on direct serial connections and on serial connections hosted on a remote agent, where the action reaches the port on the agent's host. An agent too old to support it shows the menus without the serial section; update the agent to get it.

## Terminal Size

A serial line has no way to tell the device the terminal size. SSH, local shells and telnet (via NAWS, see [Telnet](telnet.md)) report every resize to the other side; a serial connection cannot. When you resize a serial tab, termiHub reflows the text in its own view, but the device keeps whatever size it assumes (often 80×24). Full-screen programs on the device (vi, top, menu UIs) may then draw at the wrong size.

To fix this, set the size on the device side. On a Linux or BSD console, for example, run `stty rows 40 cols 120` with your tab's actual size.

## Testing with Virtual Serial Ports

**From a source checkout.** For testing without physical hardware, use the virtual serial port setup in `examples/serial/` of the termiHub repository:

```bash
# Install socat (macOS: brew install socat, Linux: sudo apt install socat)
cd examples/serial
./setup-virtual-serial.sh           # Creates /tmp/termihub-serial-a and /tmp/termihub-serial-b
python3 serial-echo-server.py       # Echo server on port B
```

Connect termiHub to `/tmp/termihub-serial-a` to test.

## Serial Troubleshooting

- **Port not appearing** — Unplug/replug the device, click Refresh. On Linux, check `dialout` group membership.
- **Garbled output** — Baud rate mismatch (most common cause). Verify it matches your device.
- **"Permission denied" (Linux)** — `sudo usermod -a -G dialout $USER`, then log out and back in.
- **"Port is busy"** — Another application has the port open. Serial ports can only be used by one application at a time. termiHub opens a port exclusively, so while a tab holds it, other programs cannot open it (programs running as root still can).
- **First bytes lost after plugging in a USB adapter (Linux)** — ModemManager opens every new serial port to look for modems, and brltty does the same for braille displays. While they probe, the device's output can go to them instead of termiHub, or the port shows as busy. ModemManager runs as root, so termiHub's exclusive open cannot keep it out. When ModemManager is running and may open the port, termiHub shows a note above the serial terminal ("ModemManager may swallow input right after connecting") after the port opens or reopens, for a port on this computer or on an agent, and logs a warning. Dismiss the note to hide it for that port until termiHub restarts. Tell ModemManager to ignore your adapter with a udev rule, for example `/etc/udev/rules.d/99-termihub-serial.rules`:

  ```text
  ACTION=="add|change", SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", ENV{ID_MM_DEVICE_IGNORE}="1"
  ```

  Use your adapter's vendor and product IDs from `lsusb`. Then run `sudo udevadm control --reload` and replug the adapter. If you don't use a mobile modem, you can also stop ModemManager with `sudo systemctl disable --now ModemManager`.
