# RDP Session Overlay

A GNOME Shell extension that displays a configurable border around the primary monitor during an active GNOME Remote Desktop RDP session on Wayland. Prepared using GH copilot, chatGPT and chat.sakana.ai

## Features

- Detects whether the GNOME Remote Desktop RDP server is enabled.
- Monitors established TCP connections on the configured RDP port, which defaults to `3389`.
- Displays the border only when the RDP connection and GNOME remote-access session handles are both active.
- Does not treat local ScreenCast recording as an RDP session.
- Supports border widths from 1 to 10 pixels.
- Supports configurable border colors with alpha transparency.
- Applies setting changes immediately.
- Automatically removes the border when the RDP connection or remote-access handles stop.

## Requirements

- GNOME Shell 45, 46, 47, or 48
- A Wayland session
- GNOME Remote Desktop with RDP enabled
- Bash
- The following commands available in `PATH`:
  - `flock`
  - `gnome-extensions`
  - `glib-compile-schemas`
  - `stat`

## Installation

From the project directory:

```bash
chmod +x install.sh
./install.sh
```

The installer:

1. Copies the extension files into `$HOME/.local/share/gnome-shell/extensions/rdp-overlay@czwarta.eu`.
2. Compiles the GSettings schema.
3. Preserves an existing installation in `$HOME/.local/share/gnome-shell/rdp-overlay-backups/`.
4. Disables the previous active extension, swaps in the new files, and enables the extension.
5. Rolls back to the previous installation if activation fails.

For an existing installation, log out and log in again if GNOME Shell does not load the updated JavaScript files. GSettings changes do not require a Shell restart.

## Configuration

Open the extension preferences:

```bash
gnome-extensions prefs rdp-overlay@czwarta.eu
```

The preferences window provides:

| Setting | Range or format | Default |
| --- | --- | --- |
| Border width | 1–10 pixels | `4` |
| Border color | Gdk RGBA color string | `rgba(255, 0, 0, 0.65)` |

Settings can also be changed with GSettings:

```bash
gsettings set org.gnome.shell.extensions.rdp-overlay border-width 6
gsettings set org.gnome.shell.extensions.rdp-overlay border-color 'rgba(255, 0, 0, 0.65)'
```

Read the current values with:

```bash
gsettings get org.gnome.shell.extensions.rdp-overlay border-width
gsettings get org.gnome.shell.extensions.rdp-overlay border-color
```

## Limitations

- The implementation is intended for GNOME Shell on Wayland.
- The overlay covers the primary monitor only.
- RDP detection depends on GNOME Remote Desktop session state and established connections on the configured RDP port.

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE).
