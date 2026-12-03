# This fork's own commands

The fork adds commands to upstream's MCP catalog: `orcaext_list`, `orcaext_set` and `object_features` in a place of
their own ("This fork"), plus acting arguments on upstream's `object_cut`, `object_split` and `part_boolean`. This area
covers those, and only those: everything upstream's own area files cover stays theirs.

## `test_fork`

`test_fork.py` - not written yet; the entry comes first, as `tools/mcp/TESTS.md` asks. Until it exists this area is
verified by hand against the running app (`porting/notes/MCP-4.md` records what was checked).

**Tests:** The fork's own settings and paint, and the acting arguments the fork added to three upstream commands.

- `orcaext_list` reads the fork's project keys (`bed_temperature_offset`, `initial_layer_bottom_surface_flow_delta`,
  `initial_layer_bottom_surface_flow_auto`) with their defaults, its app keys (MT-1, MT-2, AS-1, AS-3, MA-1, PA-1) with
  their values, and each plate's MA-1 recipe mask.
- `orcaext_set` writes one, by scope: a project key (number and bool), an app key, and a plate's `material_recipes`; the
  value reads back through `orcaext_list`, and an unknown key is refused with the scope's list.
- `object_features` lists every object's parts with their painted sets (support, seam, multi-material, fuzzy skin,
  counterbore bridging, painted modifier) and a Support Zone volume's settings; `object` keeps it to one object.
- `object_cut` with `shape` cuts a shaped hole: a circle through a box at half its height, `to_parts` on, leaves one
  object of two parts; `through` false with `depth` cuts a pocket, one part; `split_disconnected` with a plane cut gives
  the separate shells of each piece (two shells in, four parts out).
- `object_split` with `parts` moves named parts out: `one_object` into one `<source>_parts` object, otherwise one object
  each, the source keeping the rest.
- `part_boolean` with `source`, `tool` and `operation` performs the boolean without a gizmo and reports what it did,
  including the no-op case (`no_op` true, triangles unchanged) that MB-1 added.

**Decides:** by the reply of each call and by `object_list {detail}`, `object_features` and `orcaext_list` read back
after it: the number of objects and parts, their ids and types, the value a key was set to, and the painted sets. A
refusal decides by its `code`, never by its text.

**Starts from:** a fresh project with the ASCII `20mmbox-LF.stl` imported, or a Primitive part added with `part_add` where
a second part is needed. Every scenario begins with `project_new {discard_changes: true}` and a restore-prompt
`dialog_answer {button: "No"}` if it is open.

**Leaves:** a reset project, and the app's own preferences as they were: an app key the test writes is written back to
the value it read first.

**Leaves out:** the G-code a shaped or split result slices to (no slicing here); what the panels show while the acting
call runs (the acting path is deliberately gizmo-free, so there is no panel); the fork's PrintConfig keys, which
`settings_get`/`settings_set` already cover and `test_filaments_settings` tests; Support Zone painting, which needs a
drawn zone (`test_gizmos`).

**Trust:** the replies are the app's own reports, so this decides behaviour, not looks. A shaped cut that misses the
object and a `part_boolean` the kernel refuses are covered as replies, not as failures of the test.

`test_objects` also covers the new arguments on the upstream commands it owns where they touch its own scenarios
(split and cut on a plate's objects); this area repeats them here so the fork's additions have one home.
