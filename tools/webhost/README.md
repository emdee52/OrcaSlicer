# webhost - a browser front end for OrcaSlicer

One OrcaSlicer on the host, used from any browser on the LAN. This is **not** a second
slicer: the browser drives the running app through its own MCP server, so the project
state, the engine and therefore the G-code are the desktop app's. See
`porting/notes/WEB-1.md` for the measurements behind the design.

```
browser  ->  webhost.py (LAN, token, allowlist)  ->  127.0.0.1:13619/mcp  ->  OrcaSlicer
                 |                                       (bearer token from <datadir>/mcp)
                 +-> uploads/ (project_import paths)
                 +-> exports/ (G-code, screenshots; served to the browser)
```

## Requirements

- OrcaSlicer running with `--mcp` (Preferences > General > AI features also turns it on).
  The app must stay running; closing it leaves the page dead.
- Python 3.9+ on the host (this machine: `python`, not `python3`).
- The app may be minimized. Screenshots restore the window (`window_set state=normal`),
  because the whole-window capture refuses a minimized window.

## Run

```powershell
python tools\webhost\webhost.py --listen 0.0.0.0:6868 --allow 192.168.0.0/16
```

It prints the access token and writes it to `<work>\token`. Open `http://<host>:6868/`,
paste the token. Options:

| Flag | Default | Meaning |
|---|---|---|
| `--listen` | `0.0.0.0:6868` | Host and port to bind. |
| `--allow` | loopback + private ranges | Comma separated CIDRs allowed to connect. |
| `--token` | generated in `<work>\token` | Access token. |
| `--datadir` | `%APPDATA%\OrcaSlicer` | Where `mcp/server.json` and `mcp/token` live. |
| `--work` | `<datadir>\webhost` | Uploads, exports, access token. |
| `--resources` | the checkout's `resources` | Where `/icons/*.svg` come from; point it at the app's own folder for another layout. |
| `--max-upload-mb` | 512 | Upload cap. |

The browser never sees the app's MCP token. The webhost holds it and injects it.

## What the page does

- Import STL/3MF/STEP/OBJ/AMF/SVG by upload; the file is written to `uploads/` and opened
  with `project_import` by absolute path.
- Object and plate list, with sizes.
- Slice the current plate, with the app's time/filament/layer result.
- Export G-code and download it.
- Live view: the app's own 3D canvas capture (`window_screenshot target=canvas`), with
  camera buttons (`view_set`).
- Settings: Orca's sidebar shape - preset combos and filament chips, page tabs, group
  headers, hover tooltips, search, Simple/Advanced/Expert, save/delete - generated from
  `settings_list` metadata and written with `settings_set`. Drag the divider to resize the
  panel (arrow keys when focused, double-click to reset).

Not yet: 3D manipulation, gizmos, painting, per-object overrides, preview of sliced
toolpaths (the gcode download is the preview for now), multiple users.

## Security

- Token required on every request; cookie is `HttpOnly`, `SameSite=Strict`.
- CIDR allowlist on the peer address.
- Uploads are written under `uploads/`, downloads are served only from `exports/`; names
  are sanitized and paths cannot escape.
- Plain HTTP. Put it behind Tailscale or an HTTPS reverse proxy if it leaves the LAN.
