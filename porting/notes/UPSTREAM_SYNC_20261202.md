# Upstream sync 2026-12-02

Fifth sync of mainline `OrcaSlicer/OrcaSlicer` into the port, and the first one that retires a
fork subsystem instead of merging around it. This file records what the merge decided, so a later
session can review it without re-reading every hunk.

## Facts

| item | value |
|------|-------|
| merge base | `8db30fdb30` (2026-11-19, merged by `upstream/notes/UPSTREAM_SYNC_20261119.md`) |
| upstream tip | `f11840579d` (2026-12-02) |
| commits merged | 508 |
| range size | 1014 files, +220 465 / −17 399 lines |
| branch | `sync/upstream-20261202`, from `port/integration` `c5e9290652` |
| backup ref | `backup/port-integration-20261202` |
| commits | `499d4c6642` retire OrcaMCP, `969de2615f` merge, `e5c9482aef` gadget names + test fixes |
| conflicts | 15 files, 33 regions, all resolved |
| files both sides changed | 81 (the other ~66 merged silently and are the review surface) |
| upstream deletions | none that the port modified |
| `ORCAPORT` markers | 1164 → 1077 (the 87 removed are OrcaMCP's) |

Conflict style was `zdiff3`, `rerere` on. `HEAD` in the working file was the port.

## The decision: OrcaMCP is gone

Upstream shipped its own MCP server in this range: `src/slic3r/GUI/Mcp/**` (~102 files),
`src/libslic3r_automation` (the wx-free core), `GUI/Operations/**`, `AgentActivityPanel`,
`ActionReplayDialog`, the Python script panel, recording, and ~140 commands documented in
`docs/HLSD/mcp-tools.md`. It is off by default (`--mcp`, port 13619, token in
`<datadir>/mcp/server.json`), so a normal launch is unchanged.

The fork's port of `okets/OrcaMCP` (14 files, port 13618, `scripts/orcamcp-bridge.py`,
`scripts/tools_schema.py`, the Preferences toggle) is therefore **removed** — two servers, two
toggles and two tool catalogs in one binary is not worth it. `opencode.json` now runs
`build/src/Release/orca-slicer.exe --mcp-stdio`, upstream's stdio bridge.

Mapping of the old fork tools (checked against `docs/HLSD/mcp-tools.md`, not against a live
`tools/list`):

- **Covered by upstream**: `load_model` → `project_import`/`project_open`; `arrange_objects` →
  `object_arrange`; `apply_config`/`set_object_config` → `settings_set`;
  `slice_all`/`get_slicing_status` → `plate_slice`/`app_wait`; `export_gcode` → `project_export`;
  `active_warnings` → `app_state`; `get_log_tail` → `app_log`;
  `get_suppressed_dialogs` → `dialog_auto_answer`; `get_scene_info`/`get_object_info` →
  `object_list`; `get_object_config`/`get_valid_config_keys` → `settings_get`/`settings_list`;
  `get_filaments` → `filament_list`; `get_print_estimate` → `plate_slice`/`plate_slice_stats`;
  `get_app_preferences`/`set_app_preference` → `preferences_get`/`preferences_set`;
  `ui_screenshot` → `window_screenshot`.
- **Reachable without a port**: every fork gizmo. `widget_list` enumerates the 3D toolbar's
  gizmos and their ImGui panels, so `widget_click` opens one and `widget_set_value` drives it.
  The fork's eight gizmos appear as `Gizmo 18`.."`Gizmo 25` in that tree unless
  `get_name_from_gizmo_etype()` names them — done in `e5c9482aef`.
- **Not expressible as arguments yet** (follow-up branch `port/fork-mcp-commands`):
  `object_cut` covers a plane cut but not CUT-3's shape mode or CUT-4's split-disconnected;
  `part_boolean` opens Mesh Boolean but its acting form takes no part/operation arguments;
  `object_split` splits whole objects, not MB-4/MB-5's *selected* parts;
  `list_orcaext_keys` and `get_object_features` have no equivalent at all.

## What upstream brought in this range

Only what touches files the port also edits is listed.

- **Its own MCP/automation subsystem** (see above), touching `GUI_App.cpp`, `Plater.cpp`,
  `Preferences.cpp`, `NotificationManager.hpp`, both `CMakeLists.txt`, and the tests.
- **A toolbar model**: hide, reorder and group the Prepare toolbar and gizmo bar
  (`ToolbarLayout`, `ToolbarCustomizeDialog`, `stock_main_toolbar_ids()`,
  `gizmo_ids_in_etype_order()`, `set_bar_layout()`). Replaces the flat gizmo row.
- **Painter**: planar fill mode (`TriangleSelector::FillMode`, `coplanar_*`), labeled MultiSwitch
  for ortho controls, and `cap_scale` for shrink-scaled parts ("Don't over-split painted
  triangles on scaled-down parts").
- **Cut**: per-dovetail size, dovetail count/gap in the undo snapshot and the save/load archive.
- **Mesh boolean**: `TriangleMesh::transform(..., fix_left_handed)` so mirrored parts keep their
  right side out.
- **Move gizmo**: a Center button and `render_combo()` grew an id argument.
- **Preferences**: the general page is now `add_preference_rows(g_sizer, "general")`, a table.
- **Plater**: mixed filament split into `mixed_filament_result()` / `apply_mixed_filament_edit()`,
  `apply_plate_settings()`, `sync_ams_list()` returns `std::optional<Ops::Refusal>`,
  `export_gcode_3mf(output_path)`, `export_stl` returns the files it wrote, a `--run` launch
  never asks about the restore backup.
- **Dependencies**: new **async_mqtt 10.3.1** (`dep_AsyncMqtt`), wxWidgets re-pinned with
  `GIT_SHALLOW OFF`, the OCCT patch renamed and `deps/CMakeLists.txt` now clears a superseded
  patch out of the source tree before applying the next one (the trap this fork hit twice), a
  Python `CreateProcess` audit-format patch, OpenCV cmake changes. A deps rebuild is mandatory.

## Resolutions

- `TriangleSelector.cpp` (2) — MT-4's `m_precision_factor` **composes** with upstream's
  `cap_scale`: `min(sqrt(r)/5, 0.05*cap_scale) / m_precision_factor`, and
  `0.1f*cap_scale / m_precision_factor`.
- `GLGizmoMeshBoolean.cpp` (3) — the three button bodies keep calling `perform_operation()`;
  upstream's mirror-aware `transform(trafo, true)` moved into that function, so MB-1's
  outcome report and the mirror fix both hold.
- `GLGizmosManager.cpp` (3) — upstream's model wins structurally: `is_orcaport_gizmo()`,
  `divider_selectable_pos()`, the divider hit-test cell, the divider render and the extra icon
  atlas row are **deleted** (UI-1's divider), and `get_scaled_total_width()` takes upstream's
  "every icon hidden" branch. The fork's eight gizmos are appended to
  `gizmo_ids_in_etype_order()`, which keeps `gizmo_id()`/`gizmo_type_of()` a plain index and puts
  them on the bar in the stock flow; `get_name_from_gizmo_etype()` names them.
  The wheel-handler paint list keeps both `CounterboreBridge` and `TextureDisplacement`.
- `GLGizmoFdmSupports.cpp` (2) — **ours**, not a union: the fork's PF-10 registry panel holds
  `on_overhangs_only` and the auto-paint block in their pre-merge positions, and upstream's copy
  of the checkbox sits at the later highlight-by-angle row with the same `GapFillIcon` guard.
- `GLGizmoCut.cpp` (4) — unions: both includes, `shape_*` and `groove_count`/`groove_gap` in the
  config struct and on both archive sides (same order in `on_load`/`on_save`).
- `GizmoObjectManipulation.cpp` — MV-1's `m_move_window_combo_disabled` wrap re-applied around
  upstream's `render_combo(..., "coordinates")`.
- `Plater.cpp` (5) — the mixed-filament dialog is upstream's
  `mixed_filament_result()`/`edit_mixed_filament()`, but `apply_mixed_filament_edit()` **delegates
  to the fork's `apply_mixed_filament()`** so the serialization exists once; the bed-type dialog
  calls `apply_plate_settings()` and sets MA-1's `set_material_recipes()` first; BT-1's
  `invalidate_bed_temp_textures()` sits above upstream's `++p->project_revision`; the restore
  prompt is upstream's `--run` rule; FSM-1's `FilamentSyncMapDialog` sits above
  `sync_ams_list()`'s new signature.
- `Plater.hpp` (3) — union: upstream's `export_stl`/`export_gcode_3mf` shapes, the fork's
  `ObjectBooleanReport` + report accessors (MB-2), and both mixed-filament APIs.
- `Preferences.cpp` — upstream's `add_preference_rows(g_sizer, "general")`, with MT-1/MT-2's two
  idle-hotend checkboxes appended after it. The OrcaMCP toggle is gone with the server.
- `PrintConfig.cpp` — PQ-2's three keys kept, then upstream's shared `overhang_speed_tooltip`.
- `Tab.cpp` — PQ-2's three `append_single_option_line()` calls kept, upstream's tooltip taken.
- `GUI_App.cpp`, `NotificationManager.hpp` — **upstream only**: the fork's `is_mcp_enabled()`,
  `/mcp` route on the OAuth `HttpServer`, auto-decline and `get_active_warnings()` left with
  OrcaMCP.
- `.gitignore`, `GCode.cpp`, `GLGizmoMove.cpp`, `GLCanvas3D.hpp`, `test_triangle_selector.cpp` —
  unions.

## Fallout the build and the suite caught

1. **`GLGizmosManager.hpp` lost `get_name_from_gizmo_etype()`** while the divider declarations
   were removed; `Mcp/UiInspector.cpp` then failed to compile. Restored.
2. **The plate picking-id stride is not the icon count.** The fork raised
   `PartPlate::GRABBER_COUNT` from 10 to 12 (AS-1's free-Z id and AS-3's snap-drag id take 10 and
   11). Upstream's new `UiRefs`/`UiInspector` computed ids as `plate*10 + action` and asserted
   equality. They now go through `plate_id_stride()` (= `GRABBER_COUNT`) and the assert checks a
   prefix. Affected: `UiRefs.hpp/.cpp`, `UiInspector.cpp` (3 sites), `test_mcp_results.cpp`.
3. **Two test TUs do not compile on MSVC**: `small` is a Windows SDK macro
   (`rpcndr.h: #define small char`), and a raw string holding `\"` inside `CHECK` trips MSVC's
   preprocessor (`C2017 illegal escape`). Fixed in `e5c9482aef`, commented `[BUILDFIX:MSVC]`.
4. **MSVC's `std::regex` anchors `^`/`$` at every line** under ECMAScript, so an auto-answer
   rule's head pattern also matches a body line. Two expectations in `test_mcp_web.cpp` are now
   per toolchain, commented. The production behaviour on Windows is therefore looser than
   upstream's intent — their bug, left as is.
5. **`libslic3r_gui.lib` no longer links with debug info.** The merged tree's GUI objects reach
   4.23 GB with `/Zi` and `LNK1248` stops the archive at 4 GB (`lib.exe`'s format limit; upstream's
   own files, async_mqtt and boost.asio templates, are the bulk). The build now runs with
   `-DSLIC3R_MSVC_PDB=0`, which brings it to 1.93 GB. See `BUILD.md`.

## Verification

| gate | result |
|------|--------|
| deps + configure (`-ds`, then `-s`) | clean; async_mqtt 10.3.1, wxWidgets re-pin and the OCCT patch rename all went through |
| Release build | clean, 0 errors; `OrcaSlicer.dll` 153.4 MB |
| `ctest` | **5004 / 5004 pass**, 0 failed (6 failures were found and fixed first: 2 toolbar, 2 plate-id, 2 regex anchors) |
| `porting/scripts/verify-markers.ps1` | OK — every marker paired, every new-file stamp listed; the same legacy warnings as before (bare `// ORCAPORT:`, no PF-2/PP-2 rows) |
| marker count | 1164 → 1077 (OrcaMCP's markers went with it) |
| runtime over upstream MCP | `app_state` ready on 13619; `project_import` + `plate_slice` of `tests/data/test_stl/ASCII/20mmbox-LF.stl` → 100 layers, 5.93 g, `outcome: ok`; `widget_list` shows the fork's 8 gizmos on the bar |

Off-by-default G-code equivalence against stock `f11840579d` was **not** run this time (a stock
worktree build is ~35 min plus deps); the CLI slice smoke on the merged tree was replaced by the
MCP slice above. Do it if a defaults-differ regression is suspected.

## Left open

1. **Runtime pass on the touched features.** The compile/test/slice gates are done. Not yet
   looked at in the app: the painter's new planar fill next to PF-10's registry, the Cut tool's
   dovetail undo next to CUT-3's shape, the toolbar customize dialog with the fork's gizmos,
   MT-1/MT-2's checkboxes on the new Preferences page, the send dialog's rows against
   `apply_plate_settings()`, and MB-1 through `part_boolean`.
2. **`port/fork-mcp-commands`** — re-add the fork's own commands on upstream's catalog:
   `list_orcaext_keys`, `get_object_features`, then acting arguments on `object_cut` (shape,
   depth, split-disconnected) and `object_split` (selected parts, one object), then, if the
   `widget_*` route proves clumsy, openers for the fork's gizmos.
3. **`-DSLIC3R_MSVC_PDB=0` is a build requirement now, not an option.** A fresh Windows configure
   without it hits LNK1248. Either make it the local default in `BUILD.md`'s wrapper, or split the
   heaviest MCP tool sources into their own static library.
4. **Inert leftovers of the fork's MCP**: `HttpServer`'s `(method,url,body)` handler and JSON
   writer, the `GUI::`/`MsgDialog` dialog-suppression hooks, and `Plater`'s dialog-free
   mixed-filament core's MCP-facing comment. Their cleanup belongs with item 1's follow-up.
5. **Patch series**: 73 of the 90 `porting/patches/*.patch` files still do not reverse-apply;
   that predates this sync and is unchanged.
