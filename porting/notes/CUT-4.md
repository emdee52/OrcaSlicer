# CUT-4 — split the parts of a cut result that do not touch each other

Status: **implemented, build clean, libslic3r suite green (1972/1972), runtime-verified over MCP**.
Branch `port/CUT-4` off `port/integration`. The user test is the gate, as always.

## The request

> "I want a toggleable thing in the Cut gizmo that when cut will separate parts that are not
> touching. For example if we cut one thing normally it would create 2 parts, but with the toggle
> lets say there is 1 of the 2 different objects but combined as 1 solid but not touching, then it
> would separate them and treat it as its own part so we have 3 parts."

One mesh can hold several shells that do not touch. A planar cut of such a mesh puts both shells of
one side into the same result volume, so the cut shows 2 parts where the geometry is 3 solids.

User decision on the result shape: **with "Cut to parts" on the loose shells become parts of the one
result object; with it off they become separate objects.** Connectivity: a shell counts as separate
when it shares no vertex with another (faces must share the exact vertex indices).

## What already existed

Nothing new is needed to find the shells or to carry the paint: `ModelVolume::split()` →
`TriangleMesh::split()` → `its_split()` (connected patches by shared vertex indices, painted
triangles remapped by surface overlap) is the stock "Split to parts" command
(`GUI_ObjectList.cpp:3170`) and the gizmo's own contour preview already splits cut results with it
(`GLGizmoCut.cpp:2522`). The feature is the cut doing that step itself, with the user's
parts-or-objects choice.

## Design

- `ModelObjectCutAttribute::SplitDisconnectedParts` (last bit of the cut attribute bitmask; a runtime
  bitmask only, never serialized, so no `.3mf` or profile impact).
- `Cut::split_disconnected(ModelObjectPtrs&)` (`src/libslic3r/CutUtils.cpp`), run on the real result
  list right before `finalize()` in every path:
  - `perform_split` (planar + shaped),
  - `perform_by_contour` (both branches; a contour cut's internal connector-only `Cut` gets
    `m_attributes.without(SplitDisconnectedParts)`, else it would split the objects that only exist
    to hand connectors over, breaking its `size() == 2` contract),
  - `perform_with_groove` non-parts branch. The groove parts branch is dormant (the gizmo never
    offers "Cut to parts" for a dovetail cut) and its list carries a leftover object for deletion, so
    it deliberately stays out.
- Per result object: every `MODEL_PART` that is not a cut connector and is splittable is welded
  (`its_merge_vertices`) and then `split(1, /*remap_paint=*/false)`d. Welding first matters: a
  boolean result or a volume merged from pieces (`merge_solid_parts_inside_object`) carries
  duplicated vertices at the joins, which `its_split()` would read as a seam.
- `finalize()` remaps the pre-cut painting into every resulting volume afterwards, so paint stays
  with its shell (and only when the existing `keep_painting` pref / `KeepPaint` is on, exactly like a
  normal cut).
- With `KeepAsParts` the pass stops there: the shells are extra parts of the same object.
- Without it, each shell beyond the first becomes its own object: `clone_for_cut` gives it the result
  object's config, instances, materials and cut id, the shell is copied with `add_volume(*shell)` so
  it keeps its own transform and therefore its position, and `delete_volume()` removes it from the
  source (that path folds the one-volume transform invariant into the instances). Non-part volumes
  (negatives, modifiers, connector holes) are copied into the new object when their world bounding
  box reaches the shell - the rule `distribute_modifiers_from_object`/`delete_extra_modifiers` already
  use - so a hole or modifier does not silently disappear with the shell it belonged to.
- `enum_bitmask::without()` was added for that one attribute strip (`src/libslic3r/enum_bitmask.hpp`);
  the bitmask had `operator|` but no way to clear a bit.

## Where it hooks in

| Kind | Path | Anchor |
|------|------|--------|
| Core | `src/libslic3r/CutUtils.hpp` | attribute bit, `split_disconnected()` declaration |
| Core | `src/libslic3r/CutUtils.cpp` | `split_disconnected()` and the five call sites |
| Core | `src/libslic3r/enum_bitmask.hpp` | `without()` |
| GUI | `src/slic3r/GUI/Gizmos/GLGizmoCut.hpp` | `m_split_disconnected`, `gizmo_split_disconnected()`/setter for MCP |
| GUI | `src/slic3r/GUI/Gizmos/GLGizmoCut.cpp` | checkbox under the "Cut to parts" block, attribute in all three attribute builders |
| MCP | `src/slic3r/GUI/OrcaMCP/OrcaMCPGizmoTools.cpp` | `cut_gizmo` `set_keep.split_disconnected`, reported by `status` |
| Test | `tests/libslic3r/test_cut.cpp` | 4 cases |

Marker `[ORCAPORT:CUT-4]`.

## Verification

- `[Cut]` tag: 21 cases / 182 assertions passed.
  - two islands, "Cut to parts" + toggle → 1 object, 4 parts, none splittable; without the toggle
    the same cut leaves 2 parts that are still splittable.
  - two islands, toggle without parts → 4 objects, one part each, two of them on the left island.
  - a plain solid with the toggle → unchanged (2 objects, one part each), so no false splits.
  - a negative volume reaching only the left island above the plane: 4 objects, no object holds more
    than the shell plus the modifier, and the left-upper shell is the one that keeps it.
- Full `libslic3r_tests.exe`: **1972 cases / 115 524 assertions passed** (same suite, same result as
  before the change apart from the 4 new cases).
- App link clean (`build_win.bat -s --no-configure -j 8`).
- Runtime over MCP, app started with `ORCA_EXT_MCP=1`, one STL holding two 10x10x20 islands 28 mm
  apart, cut at z = 10:
  - toggle off, "Cut to parts" on → 1 object, parts `two_islands.stl_A` and `_B` (2 parts): the old
    behaviour, unchanged.
  - toggle on, "Cut to parts" on → 1 object, parts `_A_1`, `_A_2`, `_B_1`, `_B_2` (4 parts), each
    half's two islands separate.
  - toggle on, "Cut to parts" off → 4 objects, two at x 116.5..126.5 and two at x 144.5..154.5, one
    pair z 0..10 and one 10..20: one object per island per half.
  - `cut_gizmo status` reports `split_disconnected`; `scripts/tools_schema.py` regenerated (80
    tools) and carries it.
- MCP client quirk, not app code: the opencode MCP client drops an optional argument whose value is
  explicitly `false` once the schema knows the property, so `set_keep split_disconnected:false` from
  there leaves the toggle on. Direct JSON-RPC to `127.0.0.1:13618/mcp` shows the server applies
  `true` and `false` correctly (`open:false → true → false` in the same session), and the app's own
  checkbox is unaffected.

## Known limits / deliberately not done

- Only `MODEL_PART` volumes are split. Negatives/modifiers/connectors are never turned into parts;
  they follow a loose shell only when their bounding box reaches it. The source result object keeps
  the non-part volumes it already had, so a volume that reaches no remaining shell can stay on it
  inert.
- A shell that only touches another at a single vertex is welded to it during the pass (a vertex
  is shared, so the faces are one patch). Real single-point contact is non-manifold anyway.
- `its_split()` flips shells whose volume is negative, as the stock "Split to parts" does: an
  internal void boundary would become a solid part. Same behaviour the existing command has.
- Text/SVG parts lose `text_configuration` (the cut already drops it in `add_cut_volume`), and
  `counterbore_bridge_facets` are not part of `TriangleSelector::SavedPainting`, so the cut already
  does not carry them today - the split adds no new loss.
- A split result re-entered in the Cut tool re-cuts each part on its own. Not yet checked by hand;
  if the parametric re-cut misbehaves the fix is to invalidate the cut info when the toggle split
  anything (the CUT-2/CUT-3 precedent).
- Plate validation after the split reports parts close to each other, exactly as MB-4 explains:
  they were one solid a moment ago.
