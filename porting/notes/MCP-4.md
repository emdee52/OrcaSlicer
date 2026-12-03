# MCP-4 - the fork's own commands on upstream's MCP catalog

Status: implemented on `sync/upstream-20261202`, built, and verified by hand over the running app's MCP endpoint.
The sweep entry exists (`tools/mcp/test-entries/fork.md`), its `test_fork.py` is not written yet.

## Why

The 2026-12-02 sync retired OrcaMCP (`notes/UPSTREAM_SYNC_20261202.md`): upstream ships its own MCP server, and the
fork's 32 tools were mapped onto it. Probing the merged build over that server showed what was still missing:

| the fork's old tool | state after the sync |
|---|---|
| the eight gizmo drivers (`perforation_gizmo`, `tabs_gizmo`, ...) | **no port needed**: `widget_list` lists every gizmo by name and its ImGui panel, `widget_click {target: {gizmo: ...}}` opens it, `widget_set_value` drives the panel (verified on Perforations: setting Spacing to 2.5 re-validated the panel live) |
| `ui_screenshot` | **no port needed**: `window_screenshot {target: "canvas"}` captures the ImGui panels (`UI-2`'s premise no longer holds) |
| `list_orcaext_keys`, `get_object_features` | **gone**: upstream's `settings_get` reaches the fork's PrintConfig keys but not the project/app/plate ones, and `object_list` has no typed support styles or Support Zone state |
| `cut_gizmo`'s shape args, CUT-4's split | **gone**: `object_cut` acted from `z, plane, keep, upper, lower, to_parts` only |
| `split_parts` (MB-4/MB-5) | **gone**: `object_split` splits whole objects |
| `mesh_boolean_gizmo` / `boolean_parts` (MB-1) | **partial**: `part_boolean` opened the gizmo and left the picks to mouse gestures |

## What was added

Three commands in a place of their own, "This fork" (`kOrcaExt` in `NativeCommands.cpp`, first word `orcaext`):

- **`orcaext_list`** - the fork's project keys (`bed_temperature_offset`, `initial_layer_bottom_surface_flow_delta`,
  `_auto`) with defaults, its app keys (MT-1, MT-2, AS-1, AS-3, MA-1's table, PA-1's table) with values, and each plate's
  MA-1 recipe mask. The fork's PrintConfig keys are deliberately not repeated: `settings_list`/`settings_get` reach them.
- **`orcaext_set`** - writes one, by scope `project` (through `project_config` + `Plater::on_config_change`, so no preset
  is dirtied), `app` (AppConfig + the OrcaExt setters the Preferences checkboxes call) or `plate` (`material_recipes`).
  It does not publish those keys in `s_project_options_published`: a published 3MF must not carry the author's bed offset.
- **`object_features`** - per-volume paint (support, seam, multi-material, fuzzy skin, counterbore bridging, painted
  modifier) and a Support Zone volume's settings.

Acting arguments added to three upstream commands (all `[ORCAPORT]`-marked):

- **`object_cut`** - `shape` (circle/square/hexagon), `size`, `through`, `depth` (a blind pocket), `split_disconnected`.
  The Ops layer does the work: `Ops::CutObjectArgs` gained `shape/shape_size/shape_through/shape_depth/split_disconnected`,
  `cut_attributes()` builds the gizmo's shaped-cut attribute set, and `cut_object()` builds the cutter in cut space
  (`make_cookie_cutter`, sized from the instance's box; the blind side is the one the object lies on), calls
  `Cut::perform_with_shape`, invalidates the pieces' cut ids and applies them without `synchronize_model_after_cut` - the
  same post-cut steps the gizmo takes. A shape that misses the object is a refusal (`shape_misses_object`), not a silent
  no-op.
- **`object_split`** - `parts` (volumes of the object), `one_object`. It selects the volume rows and runs the object
  list's own `split_selected_parts()` / `split_selected_volumes_to_object()` (MB-4/MB-5's entry points), so the list,
  the selection and the undo step are the GUI's. Refusals come from `can_split_selected_*`, as the menu does.
- **`part_boolean`** - `source`, `tool`, `operation`, `delete_input`. It opens the gizmo on the object, picks with
  `pick_volume_index()`, sets the operation and Delete input, runs `perform_operation()` and returns MB-1's `Outcome`
  (`performed`, `no_op`, triangle and volume counts, `message`), so a boolean that cut nothing cannot read as success.
  Without any of those arguments it opens the gizmo as before.

## Verification (by hand, over `http://127.0.0.1:13619/mcp`)

| call | result |
|---|---|
| `tools/list` | 138 tools, `object_cut`, `object_split`, `part_boolean`, `orcaext_list`, `orcaext_set`, `object_features` present |
| `orcaext_list` | project keys with defaults, the app's real values (MA-1's `ASA:os=250...`, PA-1's `1:-15;5:-15;6:-15`), plate 0's recipe mask 0 |
| `orcaext_set project bed_temperature_offset 7` | wrote it, `orcaext_list` read 7 back; set to 0 afterwards |
| `object_cut {z: 10, shape: circle, size: 8, to_parts: true}` on a 20 mm box | one object, two parts (inside and outside the circle), 0 open edges |
| `object_cut {z: 12, to_parts: true, split_disconnected: true}` on that result | one object, **four** parts - each half split into its two shells (CUT-4) |
| `object_split {parts: [1], one_object: true}` after `part_add` | new object `<source>_parts`, the source keeps its part |
| `part_boolean {source: 0, tool: 1, operation: difference, delete_input: true}` | `performed: true`, `no_op: true` with MB-1's message when the kernel returned the source, counts reported |
| `object_features` | both parts, their ids/types and every painted flag |
| refusals | shape without size, `place_on_cut` with a shape, `size` without shape, a part index out of range, `one_object` on a cut object, `part_boolean` on a one-part object - each with its own code |

`ctest` and the Release build were not re-run after the last schema edit only; the build is clean and the suite last
passed 5004/5004 for the merge itself (`UPSTREAM_SYNC_20261202.md`).

## Left open

1. **`test_fork.py`** - the entry is written (`tools/mcp/test-entries/fork.md`), the test is not; add it and a
   `sweep.json` row when someone takes it. Nothing in this area runs in CI today.
2. **CUT-3's blind-pocket refusal at the object's edge** and a shaped cut on a *single part* (CUT-2) are untested:
   `object_cut` still cuts whole instances.
3. **MA-1/PA-1 reading** is listed and writeable as text; a structured read of the tables (parsed entries) would be the
   next step if agents have to reason about recipes rather than echo them.
4. The inert leftovers of OrcaMCP noted in the sync (`HttpServer`'s body handler, the GUI/MsgDialog suppression hooks) are
   still there; nothing uses them.
