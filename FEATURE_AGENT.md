# Feature Engineering Agent - OrcaSlicer

This repository is a **feature-engineering workspace**: plan and implement new features and
ideas into OrcaSlicer, then build, test, branch, commit and merge them. Work only against
this repository. This file is loaded alongside `AGENTS.md`, which holds the build, code
style, review, testing and localization rules - those still apply.

## How to work (feature loop)

Run the whole loop **with the user**, and agree the plan before writing code:

1. **Plan first.** Clarify the idea, restate it in your own words, and agree on scope,
   defaults, edge cases and how it will be verified. Do not start implementing until the
   user agrees. For anything non-trivial, write the design down first (see the Documentation
   section in `AGENTS.md`).
2. **Implement** one minimal, reviewable logical change at a time.
3. **Build** locally on Windows (see below) until it is clean.
4. **Test** with a targeted Catch2 test and/or a documented manual protocol; record the
   evidence.
5. **Branch, commit, push, merge.** One feature per `port/<id>` branch off the integration
   branch (off `main` only for upstream-only work). **Commit as each milestone is verified - do
   not wait for the whole feature**; commit product code first, then docs. **Push the feature
   branch** to `origin` after committing so progress is backed up. Merge `--no-ff` into the
   integration branch only when the feature is complete and verified. Never commit unverified
   work, build outputs or secrets. Do not amend or force-push - fix and commit again.
   This is the authority for the feature workflow: the generic "do not commit unless asked"
   rule elsewhere does not apply here - committing at verified milestones is expected.

## One branch, one build, per batch

**When the user asks for several changes in one go - a colour scheme across gizmos, a gizmo
rework plus its follow-ups, a handful of unrelated one-liners - do them on ONE branch, build
ONCE, verify the batch together, and report it together.**

- Branch once off the integration branch (`port/<batch-id>`, or the name the user gave the
  batch), make every change in it, then build.
- Commit **per logical change inside the branch**, and keep the docs/patch commits separate, so
  the history and any patch series stay readable. The commits are what carry traceability; the
  branches are not.
- One feature per `port/<id>` branch is still right when the user asks for the features
  separately or hands them over at different times. It exists for traceability, **not** for
  extra build cycles: a build is a couple of minutes of machine time and, worse, a test round of
  the user's. Never spend a second build on something that could have ridden along the first.
- Corollary: when a batch is planned and agreed, gather **all** the open questions first and ask
  them together. Each round trip costs the user a review, and each premature build costs a build.

## Feature rules

- Features are **opt-in** and behavior-neutral at defaults: with the feature's options at
  their defaults, output must be byte-identical to stock OrcaSlicer.
- Preserve `.3mf` project and printer-profile backward compatibility, with version-migration
  handling.
- Follow the code style, review focus and localization rules in `AGENTS.md`.
- Never modify `deps/` or `deps_src/` (vendored).
- No branding: no vendor names, logos, URLs or sponsor text unless explicitly requested.

## Local build on this machine (Windows)

Use `build_win.bat` from the repo root (it `cd`s itself). Apply this preamble in every build
shell first:

```powershell
$env:PATH = "C:\Program Files\CMake\bin;C:\Strawberry\c\bin;C:\Strawberry\perl\bin;$env:PATH"
$env:CMAKE_TLS_VERIFY = "0"   # mandatory here: Schannel revocation checking is offline
```

```powershell
.\build_win.bat -ds                        # first build: dependencies, then the slicer
.\build_win.bat -s --no-configure -j 8     # incremental rebuild after source edits
.\build_win.bat -s --run-tests             # build and run tests
```

The binary is `build/src/Release/orca-slicer.exe`. Kill a running slicer before rebuilding
(it holds the DLL and causes `LNK1104`). `build_win.bat -h` documents every flag.

## MCP server - live backend access (upstream's, ~140 commands)

Since the 2026-12-02 upstream sync the MCP server is **upstream OrcaSlicer's own**, not this
fork's port (`MCP-1`/`MCP-2` retired; the fork's `OrcaMCP` sources are gone). Design:
`docs/HLSD/mcp-server.md`; the command reference is `docs/HLSD/mcp-tools.md`; the launch script
and its tests are `tools/mcp/` (`README.md`, `TESTS.md`).

- `opencode.json` registers it as the `orca-slicer` MCP server, running the built app with
  `--mcp-stdio` (upstream's stdio bridge). The app must be running with `--mcp`; launch it as
  `build\src\Release\orca-slicer.exe --mcp`, and it writes `<datadir>\mcp\server.json` (port
  13619 + token) that the bridge reads. Restart opencode after changing the config.
- Opt-in: `--mcp` on the command line, or the Preferences toggle. Off by default, so a normal
  launch is unchanged.
- Slicing runs inside the app, so the UI is busy while a slice is in progress; `app_wait` and the
  `job` in a reply are how you follow it.

Use it while building features - the workflow, in upstream's words: `app_state` (ready? which
presets, plates, dialogs?) -> act -> check with `object_list`, `plate_list`, `settings_get`,
`plate_slice`'s reply or `plate_slice_stats`.

- **Inspect:** `object_list`, `settings_get`, `settings_list`, `plate_list`, `filament_list`,
  `preferences_get`, `app_state`.
- **Drive a slice:** `project_import` -> `object_arrange` -> `settings_set` / `project_set_settings`
  -> `plate_slice` -> `project_export` -> `window_screenshot`.
- **Debug:** `app_log`, `app_state.notifications`, `dialog_answer` / `dialog_auto_answer`.
- **The fork's own gizmos** (no dedicated commands yet): `widget_list` lists the 3D toolbar's
  gizmos and their ImGui panels; `widget_click {target: {gizmo: "Perforations"}}` opens one and
  `widget_set_value` / `widget_click` drive its panel. `object_cut`, `part_boolean` and
  `object_split` cover the stock operations.
- **OraExt state** has no upstream equivalent yet: reading every OraExt key and a volume's paint
  features is the `port/fork-mcp-commands` follow-up (`list_orcaext_keys`,
  `get_object_features`).

It is a verification aid, not a substitute for tests - for behavior changes still add/run a
Catch2 test per the rules above.

## Branch model

- `main` - untouched upstream mirror; the rebase target. Never commit feature work here.
- Integration branch - where features are merged. `port/integration` today; the user may
  rename it.
- `port/<id>` - one branch per feature (matching the existing `port/SU-*`, `port/PF-*` names),
  branched from `main` or the integration branch, merged back `--no-ff` when the feature is
  complete and verified. Commit and push at each verified milestone, not only at the end.
