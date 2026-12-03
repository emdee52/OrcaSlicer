# WEB-1 - Self-hosted web client over upstream MCP

Status: **P0 done** (feasibility verified against the merged build). No product code yet.

Goal: one OrcaSlicer on the host, reachable from any browser on the LAN, with the same
settings, gizmos and painting as the desktop app, and the same G-code. Upstream's MCP server
does the work; ours is a client and a proxy.

## Architecture (as verified)

```
browser (SPA)  ->  sidecar on the host  ->  127.0.0.1:13619/mcp  (upstream MCP, bearer token)
                        |                            |
                        |                            +-> the running OrcaSlicer (real engine, real state)
                        +-> upload dir (project_import by absolute path)
                        +-> export dir (project_export writes; sidecar serves the files)
```

The browser **never owns project state**. It reads and edits the host's `Model`/`PrintConfig`
through commands, so G-code parity is structural, not a second implementation.

Why not the in-app route the earlier plan assumed: after the 2026-12-02 sync the fork's
`OrcaMCP` is gone; upstream's server is loopback-only with a token, and every earlier "new
command" we planned now already exists:

| Planned (pre-sync) | Exists now |
|---|---|
| `get_object_mesh` | `project_export {format: "drc"}` (Draco, `per_object`) / `stl` |
| `get_config_schema_full` | `settings_get`/`settings_list` meta: `label`, `unit`, `min`, `max`, `mode`, `category`, `where`, `description` |
| `paint_facets` / `get_painted_facets` | `object_paint {type}` + `mouse_gesture`; `object_list {detail}` reports painted facets |
| `set_configs_batch` | `settings_set` |
| token/allowlist in `HttpServer` | upstream token + loopback; the sidecar terminates LAN and injects the token |

So: **zero C++ for this feature.** New work is a sidecar and a web client, both outside `src/`.

## P0 evidence (this build, 2026-12-03)

Build: `build/src/Release/orca-slicer.exe` + `OrcaSlicer.dll` 12-03 00:32, MCP-4 merged.
Server: `http://127.0.0.1:13619/mcp`, 138 tools, token in `<datadir>/mcp/token`,
discovery in `<datadir>/mcp/server.json` (`pid`, `port`, `token`, `url`, `version`).
A plain `POST tools/list` with `Authorization: Bearer <token>` from PowerShell returns 138
tools: the sidecar's proxy path works.

Measured on a 1080x1872 display, window maximized (canvas 586 px wide):

| Call | Result |
|---|---|
| `app_state` | 7 ms, `ready: true` |
| `project_import` STL (614 tris) | 0-30 ms, `added: 1` |
| `object_arrange` | ok, 1 plate |
| `plate_slice` | reply `ok`, 15 layers, 405 s, 4.21 g |
| `plate_slice_stats` | `summary`, `features`, `view` |
| `project_export {format: "gcode"}` | 742,688 bytes |
| `project_export {format: "drc", per_object: true}` | 3,899 bytes |
| `project_export {format: "toolpaths_obj"}` | **43,473,193 bytes** for 15 layers |
| `settings_get {keys:["layer_height"]}` | label/unit/min/mode/category/where/description |

`toolpaths_obj` is not a preview transport: 43 MB for a 15-layer part means gigabytes for a
real print. Preview goes through host screenshots (below) or client-side G-code parsing.

## Minimized window (the P0 question)

Works while minimized: `object_list`, `settings_get`, `settings_set`, `plate_slice`,
`project_export` (gcode and drc), `object_paint` (Color Painting gizmo opens), and painting
itself via `mouse_gesture`.

Does not work while minimized:

- `window_screenshot {}` -> `Error: The window is minimized or hidden` (as documented).
- `window_screenshot {target: "canvas"}` -> inconsistent: one call returned a 586x1802 image,
  a later one failed with `Error: The 3D view did not draw a frame`.

Recipe that works: `window_set {state: "normal"}` (restores without needing focus), capture
(canvas 586x1802, whole window 1080x1872), then `window_set {state: "maximized"}` to put it
back. Not verified whether the window may stay *behind* another app; WGC + `PrintWindow`
suggest yes, but that was not exercised.

## Painting (colour + supports)

`object_paint {type: "color", object: 0}` opens the gizmo; the panel is normal ImGui items and
is fully addressable (`cursor_radius` slider, `Circle`/`Sphere`/`Triangle`/`Fill` tools, the
four filament buttons, `Done`, `Erase all`).

`mouse_gesture` with a model point paints:

- `at: {object: 0, spot: "top"}` + `action: "click"` -> `painted.mmu = {"1": 442}` facets.
- `action: "drag"` with `to: [360, 480]` and `waypoints: [[320, 480]]` (logical pixels) -> 12,667 facets.
- `to: {object: 0, spot: "top"}` also accepted (degenerate drag).

Caveat, measured: the surface check is **camera-relative**. With `view_set {camera: "bottom"}`,
a top-face click is refused: `a nearer surface of the same part is in front of the point`. So
the SPA must push its camera with `view_set` before strokes, and only one client can paint at
a time. `spot` is camera-independent for choosing the point; the check is what changes.

## Dialogs the sidecar must automate

- `project_new` asks "save before continuing?" unless called with
  `{discard_changes: true, silent: true}`.
- A malformed STL (`tests/data/test_stl/ASCII/20mmbox-CR.stl`) opens **two** dialogs
  ("does not contain any geometry data", "Loading of a model file failed") and then fails the
  job with `nothing_loaded`. `dialog_answer {button: "OK"}` answers the topmost; the `dialog`
  argument is an object, not a title string.
- A STEP (`tests/data/named_single_body.step`) imported with **no** dialog. Other STEPs can
  ask for mesh options, so the sidecar needs a `dialog_auto_answer` rule, not just per-call
  handling.
- `project_export` quirks: `gcode` refuses until the plate is sliced
  (`plate_not_sliced`); `per_object` needs the target folder to exist and refuses `overwrite`
  ("plates and overwrite go with one file").

## Risks to carry into P1

1. **Command surface is three weeks old.** Names and reply shapes can move under us. Keep every
   command name in one adapter module and diff against `docs/HLSD/mcp-tools.md` after each
   merge. This is a runtime contract, not a merge conflict.
2. **Previews need the window restored** (not focused). If that proves too intrusive, fall back
   to client-side G-code parsing.
3. **Painting is camera-coupled and single-controller.** Accept one painter at a time.
4. **The app must run.** Closed app = dead page; no queue.
5. **Allowlist alone is weak.** The sidecar still needs its own token; it holds the MCP token
   and never exposes it to the browser.

## Next (P1)

Sidecar: bind LAN, CIDR allowlist, token, `/upload`, `/files`, MCP proxy with token injection,
dialog auto-answer rules. SPA: viewer from `project_export {format:"drc"}`, object/part tree
(`object_list {detail}`), settings forms from `settings_get` meta, slice + stats + G-code
download, and a preview pane that restores the window for a canvas screenshot.
Acceptance: a part sliced entirely from a browser, G-code byte-identical to the same project
sliced by hand in the GUI.

## P1 implemented and verified (2026-12-03)

`tools/webhost/` - `webhost.py` (Python 3 stdlib) and `static/` (no build step):

- LAN bind, CIDR allowlist (loopback and private ranges by default), access token with an
  `HttpOnly`/`SameSite=Strict` cookie, login page.
- `POST /api/upload` writes the file under `<work>/uploads` and returns the absolute path;
  `POST /api/rpc` proxies `{name, arguments}` to the app's MCP with the bearer token, which the
  browser never sees; `GET /api/file/<name>` serves only `<work>/exports`; relative
  `project_export.path` and `window_screenshot.save_path` are resolved into that folder.
- SPA: object/plate list, import, slice with the app's time/filament/layer result, G-code
  export and download, live view from `window_screenshot {target:"canvas"}` with
  `view_set` camera buttons, and settings for Process/Printer/Filament 1 generated from
  `settings_list` metadata (label, tooltip, unit, enum labels) and written with `settings_set`.

Verified in a real browser (Playwright) against the running app: login, object list with size
`91.5 x 19.5 x 3`, slice -> `6m 45s / 4.21 g / 15 layers / 3.05 mm`, G-code download (743 KB),
canvas view 586x1010, and a `layer_height` edit that `settings_get` then read back.

### Gotchas found while wiring it

- `object_list {detail: true}` has **no** top-level `size`; it is `bbox.size`.
- `settings_list` returns `{items:[{key, value, meta}], total, offset, next_offset}` and takes a
  page name as `where` (e.g. `Quality` -> 130 settings). `settings_list_pages` gives
  `{pages:[{page, groups:[{group, settings}]}]}`.
- **A call whose arguments do not match a tool's schema opens a native file picker** (it falls
  back to the person's form). `dialog_answer` cannot press one, and `dialog_auto_answer`
  registered afterwards does **not** answer the picker already open (measured: `uses: 0`).
  Every call then fails with "A modal dialog is open". Closing it needed an OS-level `WM_CLOSE`
  on the process's `#32770` windows. Prevention only: the sidecar must always send real
  arguments and never call a tool whose schema is empty by accident.
- While a native picker is open, `app_state` still replies, so a client can detect the wedge but
  not clear it.

### Still missing

3D geometry in the browser (`project_export {format:"drc"}` is available for it), object
transforms, gizmos, painting, per-object overrides and height ranges, sliced toolpath preview
(host screenshots for now), multi-user.

## P2 - the settings pane now looks like the app's (2026-12-03)

Same files, static only; no sidecar change. The pane follows Orca's sidebar shape:

- **Preset header** - printer combo, filament chips 1..n tinted with the real `#RRGGBB` from
  `filament_list`, the active slot's filament combo, process combo. Each label switches which
  preset's settings the pages edit; each combo calls `preset_select`. `app_state.presets` marks
  the selection (`preset_list` carries no selected flag in practice).
- **Page tabs** in the app's order (Quality, Strength, Speed, Support, Multimaterial, Others),
  built from the first segment of `meta.where`; filament opens on `Filament`, printer on
  `Basic information`.
- **Group headers** from the second segment of `meta.where`, grouped in first-appearance order.
  The raw reply interleaves groups (definition order), so the rows are regrouped client-side;
  without that, "Overhangs" and "Walls and surfaces" appear twice on the Quality page.
- **Rows** put the tooltip on the label (hover) instead of printing the description inline,
  the unit after the control, an enum as a select with the app's labels, and a teal dot while a
  value differs from what was loaded.
- **Search** spans the whole type, not the open page, and shows hits as `Page > Group`.
- **Visibility** Simple/Advanced/Expert filters on `meta.mode` locally; the host's own mode is
  read from `app_state.mode` but never changed.
- **Save / Delete** via `preset_save` (name dialog, replace checkbox) and `preset_delete`.
- One `settings_list {include_meta:true, limit:500, offset}` sweep per type; the 100-item
  default page was silently truncating Quality (130) before.

Verified in the browser: edit `layer_height` -> app reads `0.24`, dot shown, revert clears it;
search `ironing` -> 18 hits across five pages; mode Simple -> 7 rows, Expert -> 130; filament
chip 2 -> 24 filament settings; process preset `0.20 PLA HF` -> `0.08 Extra Fine` -> back,
with `app_state.presets.process` following each time.

Left for later: per-extruder rows for vector settings (they show as one comma field), rich
tooltips, the preset edit dialog behind the pencil (it only switches target today), and
marking `meta.mode` on rows.

## P2b - layout, extruder strip, speed pairs, filament rows (2026-12-03)

- **Layout is now Orca's**: settings pane on the left, 3D view in the middle, objects and the
  slice/export buttons on the right. The pane keeps its own scroll; the save/delete footer
  sticks to the bottom.
- **Per-extruder values follow Orca's own model**, not one row per value. The desktop binds a
  per-extruder setting to `option=inner_wall_speed[0]` and switches the index with the T1..Tn
  strip above the settings (confirmed in `widget_list`: one `TextInput option=inner_wall_speed[0]`,
  `buttons T1 HF..T4 HF`). The pane does the same: a T1..Tn strip from `nozzle_diameter` and
  `nozzle_volume_type` (`T1 HF`), and each vector setting shows the selected extruder's entry.
  An edit reads the whole vector, replaces that one entry and sends it back, so the other
  extruders keep their values (verified: `600,600,301,600,...` while on T3, then back to 300).
  Eight T rows per setting, which is what a raw `floats` field implies, are not what the app
  shows and made the page unusable.
- **Speed page shows speeds or their volumetric alternatives**, never both, as
  `ConfigManipulation` does: with `enable_volumetric_speeds` off the `*_speed` rows show and the
  `*_volumetric_flow` pairs hide; flipping the checkbox swaps them (measured: 0/54 -> 12/54).
- **Filament** is a row per slot like Orca's list: colour chip with the slot number, preset
  combo, pencil, plus the `+` and `-` buttons in the section header (`filament_add`,
  `filament_delete` of the last slot). Adding and deleting worked against the app (4 -> 3 -> 4).

## P2c - markers and filament page order (2026-12-03)

- **Per-extruder marker**: a row whose value holds one entry per extruder (a comma vector) gets
  a small extruder glyph next to its label, tooltip naming the T strip. The app's own icon
  (`multi_extruder`, `OG_CustomCtrl.cpp:849`) marks *variant* options, and its field binds
  `inner_wall_speed[0]` regardless of the strip selection - measured by switching T1..T4 with
  `widget_click` and reading the widget each time. So the web pane marks the per-extruder case
  itself instead of copying an icon the app does not draw there.
- **Per-nozzle marker and filament variants**: the keys the app can configure per nozzle volume
  type are `PrintConfig.cpp`'s `filament_options_with_variant` set; rows for those carry the
  nozzle glyph with the tooltip the app's legend uses. A filament variant *switch* (the app's
  `m_variant_combo`) is not wired: MCP does not expose the variant index a field binds to, and
  guessing it would write another nozzle's value.
- **Filament page order** now follows `Tab.cpp`'s `add_options_page` calls: Filament, Cooling,
  Advanced, Multimaterial, Dependencies, Notes, Setting Overrides, then any unknown page.
- Single-string settings (gcode fields) take the whole row, as the app's multiline fields do.

## P2d - control types and the variant index (2026-12-03)

Boolean settings arrived as text: `coBools` values come back as `"0,0"` / `"nil,nil"`, and the
pane only treated `bool` (scalar) as a checkbox, so every per-extruder boolean was a text field.

- `bools` -> a checkbox bound to the extruder's entry; writing replaces that entry and keeps the
  rest, so `nil` in the untouched entries stays `nil` (`activate_air_filtration` "0,0" -> "0,1" ->
  "0,0" measured).
- `enums` -> a select with the app's labels; `ints` -> a number input with `meta.min` and step 1.
- **`meta.active` is the map a vector needs.** For 4 High Flow extruders `inner_wall_speed` has 8
  entries and `meta.active = [1,3,5,7]`, with `meta.variants` naming each entry
  (`"extruder 3: Direct Drive High Flow"`). The pane had been treating the strip index as the
  vector index, i.e. T3 wrote entry 2 (`"extruder 2: Standard"`) instead of entry 5. It now
  resolves `active[extruder]` for every vector control. Verified: on T3, `inner_wall_speed` wrote
  index 5 and the app read `600,600,300,600,300,555,300,600`, then back.
- Filament vectors are indexed the same way: `filament_wipe` has 2 entries (Standard/High Flow)
  with `active = [1,1,1,1]`, so every extruder edits the High Flow entry the filament uses.

## P2e - plate type and mixed filaments (2026-12-03)

- **Plate type**: each plate card in the Objects pane carries the plate's bed type, read from
  `plate_get_settings {plate, include_meta}` (`curr_bed_type`, `meta.values` + `meta.labels`,
  selected from `effective` because `value` is null while the plate follows the global), written
  with `plate_set_settings {plate, values: {curr_bed_type}}`. Verified: "Cool Plate" written and
  read back, then "Textured Cool Plate" restored.
- **Mixed filaments**: `filament_list` rows with `mixed: true` get their own row - blended colour
  chip, "Mixed 1 + 2" with the ratios, a `broken` marker - instead of a preset combo. The pencil
  opens a component dialog (slot select per component, whole percentages, `+ component`, total must
  be 100 and slots must not repeat) that calls `filament_add_mixed` or `filament_edit_mixed`; the
  `x` calls `filament_delete` on the slot. "Add Mixed Filament" sits under the list, where the app
  puts it. Verified end to end: added slot 5 as 1+2 at 50/50 (colour `#F46932`), edited to 60/40
  (colour `#F35B2F`), deleted, `filament_list` back to four physical slots.
- The dialog covers 2..n components, so a mix the app would refuse (one slot repeated, or a sum
  other than 100) cannot be submitted: Add stays disabled with the reason next to the total.

### P2f - the mix dialog now follows the app's (same day)

`MixedFilamentDialog.cpp` is the model (`MAX_COMPONENTS = 3`): rows of "Filament N" with a colour
dot and a combo of the physical slots, `+ Filament` until three, a live result swatch, and the
ratio picker the app uses for each count - a **draggable ratio bar** for two components (blend
gradient with a divider) and a **barycentric triangle** for three, drawn by sampling the blend per
4x4 cell and draggable as a point. Percentages sit under the picker, and both clamp to the app's
1% minimum. Verified: bar drag 50/50 -> 70/30, third component -> triangle with 34/33/33, triangle
drag -> 20/40/40, then `filament_add_mixed` wrote `[1,2,3] 20/40/40` (colour `#998C3A`).
Rows grey out a slot another row already holds, so a duplicate mix cannot be built.

## P2g - the app's own icons (2026-12-03)

`StaticLine` draws `resources/images/<icon>.svg` at 18 px before every group title, and
`add_options_page(L"Page", "icon")` gives each settings page one. The names are not in the MCP
data, so `tools/webhost/gen_group_icons.py` reads them out of `Tab.cpp` into
`static/group_icons.json`:

```json
{"pages": {"Quality": "custom-gcode_quality", ...},
 "groups": {"Quality > Layer height": "param_layer_height", ...},
 "bare": {"Layer height": "param_layer_height", ...}}
```

22 pages, 84 groups, 72 bare entries. `webhost.py` serves the SVGs at `/icons/<name>.svg` from
`resources/images` (name whitelisted to `param_*` / `custom-gcode_*`, `--resources` for a build
that keeps its own copy), and the SPA puts them before each group title and page tab. Verified:
tab icons load (`custom-gcode_quality` etc., 16 px), group icons load (`param_layer_height`,
`param_precision`, `param_wall_surface`, ... 18 px), the unmapped "Other" page has none, and
`/icons/../webhost.py` is 404.

Maintenance: re-run the generator after an upstream merge that adds or renames groups; a missing
entry renders the row without an icon rather than breaking. `where` titles are translated when the
app runs in another language, so those lookups miss and the icon is simply absent.

### P2h - the preset sections and per-extruder markers use the app's assets too

- Printer / Filament / Process headers show `printer.svg`, `filament.svg`, `process.svg` (the same
  names the sidebar passes to `ScalableButton` in `Plater.cpp:2858`, `:3318` and
  `ParamsPanel.cpp:281`), and every pencil is `edit.svg` (`Field.cpp:2338` uses the same name).
- The per-extruder marker is the app's `multi_extruder.svg` (the legend icon of
  `Tab.cpp:600`), not a drawn glyph; the per-nozzle marker keeps its own shape so the two remain
  distinguishable.
- `/icons/<name>.svg` now serves any name in `resources/images`, not just `param_*`/
  `custom-gcode_*`; the name is still `[A-Za-z0-9_-]+` with no separators, so it cannot escape the
  folder (verified `/icons/../webhost.py` 404).
- The generator now drops an icon whose SVG is missing (`advanced` is referenced by some groups but
  ships as no file), so no broken image reaches the page; `assetIcon` also removes itself on a load
  error.

### P2i - resizable settings panel (2026-12-03)

A splitter column sits between the settings pane and the view (`#split`, `role="separator"`).
Drag it to set the width; arrow keys move it by 20 px when focused; double-click returns to 470.
The width is one CSS variable (`--side` on `main`, default 470px) so the grid stays declarative and
the `< 900px` media query still collapses to one column with the splitter hidden. Clamped to
280 px minimum and `innerWidth - 430` so the view cannot be squeezed away; the value is kept in
`localStorage` (`orcaweb.side`) and restored on load. Verified: drag 470 -> 600 (grid
`600px 5px 1190px 250px`), reload restores 600, double-click gives 470, ArrowLeft 450.

### P2j - value boxes were twice too wide (2026-12-03)

Switching ints to `<input type=number>` silently dropped them out of the shared field rule
(`.sin input[type=text]`), so they kept the browser's 169px default and overflowed the 118px column;
a long unit such as `mm/s or %` then ran past the pane. Now: value boxes are a fixed 90px, selects
keep 118px, the row's control column is `auto` so the unit sits right after the box, and the field
rule covers `[type=number]` (spinners hidden). Measured after: input 90px (was 169.6), `mm/s or %`
inside the row, `#settings` scrollWidth == clientWidth (no horizontal overflow).

### P2k - the unit lives inside the field (2026-12-03)

The value box is one bordered element holding the number and its unit, value left-aligned and unit
right-aligned inside, as `Field` draws it. `.field` is 110px fixed, the input flexes with
`min-width: 0` and no fixed width, the unit `flex: 0 0 auto`. Two wrong turns recorded for the next
one: a `width: 100%` input inside an auto-width flex box inflates the whole field to the input's
default (~180px), and without `min-width: 0` the unit gets clipped. Measured after: field 110,
input 84, `mm/s or %` 54px visible, no overflow.

### P2l - section order per page is the app's (2026-12-03)

`settings_list` returns settings in definition order, which interleaves groups, so the pane used to
show whichever group happened to come first. The generator now also records each page's
`new_optgroup` sequence (`order` in `group_icons.json`, 24 pages), and `renderRows` sorts the groups
by it: page rank first (so cross-page search results follow the tab order), then the group's place
on its page, unknown groups last. Verified group-by-group against `Tab.cpp` for all six process
pages:

| Page | Order |
|---|---|
| Quality | Layer height, Line width, Seam, Precision, Ironing, Z contouring, Wall generator, Walls and surfaces, Bridging, Overhangs |
| Strength | Walls, Top/bottom shells, Infill, Advanced |
| Speed | Speed definition, First layer speed, Other layers speed, Overhang speed, Travel speed, Acceleration, Junction Deviation, Jerk(XY), Advanced |
| Support | Support, Raft, Filament for Supports, Multi material, Transition layers, Support ironing, Advanced, Tree supports |
| Multimaterial | Prime tower, Filament for Features, Ooze prevention, Flush options, Advanced |
| Others | Skirt, Brim, Special mode, Fuzzy skin, G-code output, Change extrusion role G-code, Post-processing Scripts, Slicing Pipeline Plugin, Plugin Configuration, Notes |

"Notes" lands last because its optgroup uses the `"note"` icon with a third argument, which the
page-order regex does not read; its position is already the right one.

### P2m - one focus ring, on the field (2026-12-03)

The input kept the browser's default focus outline inside the unit field, so focus drew a white ring
straight across the number and the unit, on top of the wrapper's teal border. `.sin input` and
`.sin select` now set `outline: none`: a unit field shows the accent border on `.field`
(`:focus-within`), a bare control (wide string, select) shows it on its own border. Verified:
focused `layer_height` has `outline: none`, its `.field` border `rgb(16,163,127)`.














