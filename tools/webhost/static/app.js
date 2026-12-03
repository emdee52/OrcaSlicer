"use strict";

/* OrcaSlicer web client: drives the running app through its MCP server.
   The project state lives in the app; this page only reads and edits it. */

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) n.setAttribute(k, v);
  }
  for (const kid of kids) n.append(kid);
  return n;
};

/* Page order as the app's tabs list them (Tab.cpp: add_options_page order). */
const PAGE_ORDER = {
  process: ["Quality", "Strength", "Speed", "Support", "Multimaterial", "Others"],
  filament: ["Filament", "Cooling", "Advanced", "Multimaterial", "Dependencies", "Notes", "Setting Overrides"],
  printer: ["Basic information"],
};

/* Keys the app can configure per nozzle volume type (PrintConfig.cpp: filament_options_with_variant). */
const FILAMENT_VARIANT = new Set([
  "filament_flow_ratio", "filament_max_volumetric_speed", "filament_max_external_volumetric_speed",
  "filament_ramming_volumetric_speed", "filament_pre_cooling_temperature", "filament_ramming_travel_time",
  "filament_ramming_volumetric_speed_nc", "filament_pre_cooling_temperature_nc", "filament_ramming_travel_time_nc",
  "filament_retract_length_nc", "filament_preheat_temperature_delta", "filament_extruder_variant",
  "filament_retraction_length", "filament_z_hop", "filament_z_hop_types", "filament_retract_lift_above",
  "filament_retract_lift_below", "filament_retract_lift_enforce", "filament_retract_restart_extra",
  "filament_retract_length_toolchange", "filament_retract_restart_extra_toolchange", "filament_retraction_speed",
  "filament_deretraction_speed", "filament_retraction_minimum_travel", "filament_retract_when_changing_layer",
  "filament_wipe", "filament_wipe_distance", "filament_retract_before_wipe", "filament_retract_after_wipe",
  "filament_long_retractions_when_cut", "filament_retraction_distances_when_cut", "long_retractions_when_ec",
  "retraction_distances_when_ec", "nozzle_temperature_initial_layer", "nozzle_temperature",
  "filament_flush_volumetric_speed", "filament_flush_temp", "filament_cooling_before_tower",
  "volumetric_speed_coefficients", "filament_adaptive_volumetric_speed", "filament_ironing_flow",
  "filament_ironing_spacing", "filament_ironing_inset", "filament_ironing_speed", "enable_pressure_advance",
  "pressure_advance", "adaptive_pressure_advance", "adaptive_pressure_advance_model",
  "adaptive_pressure_advance_overhangs", "adaptive_pressure_advance_bridges", "fan_min_speed", "fan_max_speed",
  "additional_cooling_fan_speed", "filament_minimal_purge_on_wipe_tower", "filament_multitool_ramming",
  "filament_multitool_ramming_volume", "filament_multitool_ramming_flow", "nozzle_temperature_range_low",
  "nozzle_temperature_range_high", "activate_air_filtration", "activate_air_filtration_during_print",
  "activate_air_filtration_on_completion", "during_print_exhaust_fan_speed", "complete_print_exhaust_fan_speed",
]);

const icon = (kind, title) => el("span", { class: "ico " + kind, title });

const S = {
  app: null,  target: { type: "process", slot: 1 },
  cache: {},          // "process" | "printer" | "filament:1" -> {items, pages, saved}
  page: null,
  mode: "expert",
  search: "",
  presets: { printer: [], process: [], filament: [] },
  filaments: [],
  extruder: 0,
  extruders: 1,
  extruderLabels: [],
  gcode: null,
  timer: null,
};

/* ---------- transport ---------- */

async function rpc(name, args = {}) {
  const res = await fetch("/api/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, arguments: args }),
  });
  let body;
  try { body = await res.json(); } catch { throw new Error("HTTP " + res.status); }
  if (!res.ok) throw new Error(body.error || "HTTP " + res.status);
  if (!body.ok) throw new Error(body.error || "call failed");
  return body.result;
}

/* A call that needs a dialog answers it here; the reply is shown, never retried. */
async function call(name, args = {}) {
  const payload = await rpc(name, args);
  if (payload && payload.status === "blocked_by_dialog") {
    showDialog(payload.dialogs, payload.job);
    return payload;
  }
  return payload;
}

function status(text, bad) {
  const s = $("#status");
  s.textContent = text;
  s.style.color = bad ? "#e06c75" : "";
}

function showDialog(dialogs, job) {
  const d = (dialogs || [])[0];
  if (!d) return;
  $("#dialogText").textContent = d.message || d.title || "The app is asking.";
  const bar = $("#dialogButtons");
  bar.replaceChildren();
  for (const b of d.buttons || [{ label: "OK" }]) {
    bar.append(el("button", { text: b.label, onclick: async () => {
      try {
        await rpc("dialog_answer", { button: b.label });
        $("#dialog").hidden = true;
        if (job) await rpc("app_wait", { for: "job", job, timeout_s: 30 }).catch(() => {});
        await boot(false);
      } catch (e) { status(e.message, true); }
    } }));
  }
  $("#dialog").hidden = false;
}

/* ---------- boot ---------- */

async function boot(full = true) {
  try {
    S.app = await rpc("app_state", {});
    $("#version").textContent = S.app.version ? "v" + S.app.version : "";
    status(S.app.ready ? "ready" : "starting…");
    if (S.app.dialogs && S.app.dialogs.length) showDialog(S.app.dialogs);
    if (full && S.app.mode) {
      S.mode = S.app.mode === "develop" ? "expert" : S.app.mode;
      $("#mode").value = S.mode;
    }
    await loadObjects();
    if (full) {
      await loadPresetData();
      await loadTarget(true);
    }
  } catch (e) {
    status(e.message, true);
  }
}

/* ---------- objects ---------- */

async function loadObjects() {
  const list = await rpc("object_list", { detail: true });
  const root = $("#plates");
  root.replaceChildren();
  let count = 0;
  for (const plate of list.plates || []) {
    const box = el("div", { class: "plate" }, [el("b", { text: "Plate " + (plate.index + 1) })]);
    for (const o of plate.objects || []) {
      count++;
      const size = (o.bbox?.size || o.size || []).map((v) => Math.round(v * 10) / 10).join(" x ");
      box.append(el("div", { class: "obj" }, [
        el("span", { text: o.name }),
        el("span", { text: size + " mm" }),
      ]));
    }
    const bed = await plateBedRow(plate.index);
    if (bed) box.append(bed);
    root.append(box);
  }
  if (!count) root.append(el("div", { class: "muted", text: "No objects. Import a model." }));
  $("#slice").disabled = count === 0;
}

/* The plate's own bed type, as the Plate Settings dialog sets it. */
async function plateBedRow(index) {
  let info;
  try {
    info = await rpc("plate_get_settings", { plate: index, include_meta: true });
  } catch {
    return null;
  }
  const bed = (info.items || []).find((i) => i.key === "curr_bed_type");
  if (!bed) return null;
  const meta = bed.meta || {};
  const sel = el("select", { class: "pselect" });
  const values = meta.values || [], labels = meta.labels || [];
  values.forEach((v, i) => sel.append(el("option", { value: v, text: labels[i] || v })));
  sel.value = bed.effective || bed.value || values[0];
  sel.title = "Plate type (this plate)";
  sel.addEventListener("change", async () => {
    try {
      await call("plate_set_settings", { plate: index, values: { curr_bed_type: sel.value } });
      status("plate type: " + sel.value);
      await loadObjects();
    } catch (e) {
      status(e.message, true);
    }
  });
  return el("div", { class: "prow bedrow" }, [
    el("span", { class: "plab", text: "Plate type" }),
    sel,
    el("span"),
  ]);
}

async function importFile(file) {
  status("uploading " + file.name + "…");
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: { "X-Filename": encodeURIComponent(file.name) },
    body: file,
  });
  const up = await res.json();
  if (!res.ok) throw new Error(up.error || "upload failed");
  status("importing…");
  const r = await call("project_import", { paths: [up.path], silent: true });
  if (r && r.status === "blocked_by_dialog") return;
  status("imported " + file.name);
  await loadObjects();
}

async function slice() {
  status("slicing…");
  const r = await call("plate_slice", { plates: "current" });
  if (r && r.status === "blocked_by_dialog") return;
  const plate = (r.plates || [])[0];
  const box = $("#stats");
  box.replaceChildren();
  if (!plate || plate.outcome !== "ok") {
    const n = (r.notifications || []).map((x) => x.text).join("\n");
    box.append(el("div", { text: "Slice: " + (plate ? plate.outcome : "failed") + (n ? "\n" + n : "") }));
    status("slice " + (plate ? plate.outcome : "failed"), true);
    return;
  }
  for (const [k, v] of [["Time", plate.time],
                        ["Filament", plate.filament_g + " g / " + plate.filament_m + " m"],
                        ["Layers", String(plate.layers)],
                        ["Height", plate.max_z + " mm"]]) {
    box.append(el("div", {}, [el("b", { text: k + ": " }), el("span", { text: String(v) })]));
  }
  $("#export").disabled = false;
  status("sliced");
}

async function exportGcode() {
  const name = "plate-" + new Date().toISOString().replace(/[:.]/g, "-") + ".gcode";
  status("exporting…");
  const r = await call("project_export", { format: "gcode", path: name, overwrite: true });
  if (r && r.export === "ok") {
    S.gcode = name;
    const a = $("#download");
    a.href = "/api/file/" + encodeURIComponent(name);
    a.hidden = false;
    status("exported");
  } else {
    status(r && r.export ? "export " + r.export : "export failed", true);
  }
}

/* ---------- view ---------- */

async function shot() {
  status("capturing view…");
  if (S.app?.window?.minimized) {
    await rpc("window_set", { state: "normal" });
    await rpc("app_wait", { for: "idle", timeout_s: 20 }).catch(() => {});
  }
  const name = "view-" + Date.now() + ".png";
  const r = await call("window_screenshot", {
    target: "canvas", save_path: name, overwrite: true, include_image: false,
  });
  if (r && r.status === "blocked_by_dialog") return;
  $("#preview").src = "/api/file/" + encodeURIComponent(name) + "?v=" + Date.now();
  status("view updated");
}

async function camera(view) {
  await rpc("view_set", { camera: view });
  await shot();
}

/* ---------- presets ---------- */

function targetKey(t = S.target) {
  return t.type === "filament" ? "filament:" + t.slot : t.type;
}

async function loadPresetData() {
  const [printer, process, filament, fils] = await Promise.all([
    rpc("preset_list", { type: "printer", limit: 500 }),
    rpc("preset_list", { type: "process", limit: 500 }),
    rpc("preset_list", { type: "filament", limit: 500 }),
    rpc("filament_list", {}),
  ]);
  S.presets.printer = printer.items || [];
  S.presets.process = process.items || [];
  S.presets.filament = filament.items || [];
  S.filaments = fils.filaments || [];
  await loadExtruders();
  renderPresets();
}

/* Orca shows one field per setting, bound to the extruder picked in its T1..Tn strip. */
async function loadExtruders() {
  try {
    const g = await rpc("settings_get", {
      type: "printer", keys: ["nozzle_diameter", "nozzle_volume_type"],
    });
    const val = (k) => String(g.items?.find((i) => i.key === k)?.value || "");
    const diam = val("nozzle_diameter").split(",").filter(Boolean);
    S.extruders = Math.max(1, diam.length);
    S.extruderLabels = val("nozzle_volume_type").split(",") .filter(Boolean)
      .map((v) => (v === "High Flow" ? "HF" : v === "Standard" ? "SF" : ""));
  } catch {
    S.extruders = 1;
    S.extruderLabels = [];
  }
  if (S.extruder >= S.extruders) S.extruder = 0;
}

function renderExtruderTabs() {
  const root = $("#extabs");
  root.replaceChildren();
  root.hidden = S.extruders < 2;
  for (let i = 0; i < S.extruders; i++) {
    root.append(el("button", {
      class: i === S.extruder ? "on" : "",
      text: "T" + (i + 1) + (S.extruderLabels[i] ? " " + S.extruderLabels[i] : ""),
      onclick: () => { S.extruder = i; renderExtruderTabs(); renderRows(); },
    }));
  }
}

function presetLabel(p) {
  return p.alias || p.name;
}

function renderPresets() {
  const root = $("#presets");
  root.replaceChildren();

  const selPrinter = S.app?.presets?.printer;
  const selProcess = S.app?.presets?.process;
  const selFilaments = S.app?.presets?.filaments || [];

  const printerSel = presetSelect(S.presets.printer, selPrinter);
  printerSel.addEventListener("change", () => changePreset("printer", printerSel.value));
  root.append(el("div", { class: "prow" + (S.target.type === "printer" ? " on" : "") }, [
    el("button", { class: "plab", text: "Printer", title: "Show the printer's settings", onclick: () => setTarget("printer") }),
    printerSel,
    el("button", { class: "pens", text: "✎", title: "Show the printer's settings", onclick: () => setTarget("printer") }),
  ]));

  root.append(el("div", { class: "fh row" }, [
    el("span", { text: "Filament" }),
    el("span", { class: "fspace" }),
    el("button", { class: "mini", text: "+", title: "Add a filament slot", onclick: () => addFilament() }),
    el("button", { class: "mini", text: "−", title: "Remove the last filament slot", onclick: () => removeFilament() }),
  ]));
  const rows = el("div", { class: "filrows" });
  S.filaments.forEach((f, i) => {
    const slot = f.filament_slot || i + 1;
    const active = S.target.type === "filament" && S.target.slot === slot;
    const chip = el("button", {
      class: "chip" + (active ? " on" : ""),
      style: "background:" + (f.colour || "#666"),
      title: (f.mixed ? "Mixed filament" : (f.preset || "filament " + slot)),
      text: String(slot),
      onclick: () => setTarget("filament", slot),
    });
    let mid, act;
    if (f.mixed) {
      const comps = (f.components || []).filter((c) => c > 0);
      mid = el("div", { class: "filname" + (f.broken ? " broken" : "") }, [
        el("span", { text: "Mixed " + comps.join(" + ") }),
        el("small", { text: (f.ratios || []).join(" / ") + " %" + (f.broken ? " · broken" : "") }),
      ]);
      act = el("div", { class: "fact" }, [
        el("button", { class: "pens", text: "✎", title: "Edit the mix", onclick: () => openMix(slot) }),
        el("button", { class: "pens", text: "×", title: "Delete the mix", onclick: () => deleteMixed(slot) }),
      ]);
    } else {
      const sel = presetSelect(filamentChoices(slot), selFilaments[slot - 1]);
      sel.addEventListener("change", () => changePreset("filament", sel.value, slot));
      mid = sel;
      act = el("div", { class: "fact" }, [
        el("button", { class: "pens", text: "✎", title: "Show this filament's settings", onclick: () => setTarget("filament", slot) }),
      ]);
    }
    rows.append(el("div", { class: "filrow" + (active ? " on" : "") }, [chip, mid, act]));
  });
  root.append(rows);
  root.append(el("div", { class: "row" }, [
    el("button", { class: "widebtn", text: "Add Mixed Filament", onclick: () => openMix(null) }),
  ]));

  const procSel = presetSelect(S.presets.process, selProcess);
  procSel.addEventListener("change", () => changePreset("process", procSel.value));
  root.append(el("div", { class: "prow" + (S.target.type === "process" ? " on" : "") }, [
    el("button", { class: "plab", text: "Process", title: "Show the process's settings", onclick: () => setTarget("process") }),
    procSel,
    el("button", { class: "pens", text: "✎", title: "Show the process's settings", onclick: () => setTarget("process") }),
  ]));

  updateDeleteButton();
}

function presetSelect(list, current) {
  const sel = el("select", { class: "pselect" });
  for (const p of list) sel.append(el("option", { value: p.name, text: presetLabel(p) }));
  if (current) sel.value = bestMatch(list, current);
  return sel;
}

function filamentChoices(slot) {
  const type = S.filaments[slot - 1]?.type;
  if (!type) return S.presets.filament;
  const same = S.presets.filament.filter((p) => !p.filament_type || p.filament_type === type);
  return same.length ? same : S.presets.filament;
}

async function addFilament() {
  const r = await call("filament_add", {});
  if (r && r.status === "blocked_by_dialog") return;
  await afterFilamentChange();
}

async function removeFilament() {
  if (S.filaments.length <= 1) return;
  const r = await call("filament_delete", { filament_slot: S.filaments.length });
  if (r && r.status === "blocked_by_dialog") return;
  await afterFilamentChange();
}

async function afterFilamentChange() {
  await rpc("app_wait", { for: "idle", timeout_s: 20 }).catch(() => {});
  S.cache = {};
  await boot(false);
  await loadPresetData();
  await loadTarget(true);
}

/* ---------- mixed filaments ---------- */

let mixSlot = null;

function physicalSlots() {
  return S.filaments.filter((f) => !f.mixed).map((f) => f.filament_slot);
}

function mixRow(values) {
  const [slot, pct] = values;
  const row = el("div", { class: "mixrow" });
  const sel = el("select");
  for (const s of physicalSlots()) {
    const f = S.filaments.find((x) => x.filament_slot === s);
    sel.append(el("option", { value: String(s), text: s + " · " + (f?.preset || f?.type || "") }));
  }
  sel.value = String(slot);
  const num = el("input", { type: "number", min: "0", max: "100", step: "1", value: String(pct) });
  const del = el("button", { class: "pens", text: "×", title: "Remove this component", onclick: () => { row.remove(); updateMixSum(); } });
  row.append(sel, num, del);
  row.addEventListener("input", updateMixSum);
  return row;
}

function openMix(slot) {
  mixSlot = slot ?? null;
  const f = slot ? S.filaments.find((x) => x.filament_slot === slot) : null;
  let comps = (f?.components || []).filter((c) => c > 0);
  let ratios = f?.ratios || [];
  const phys = physicalSlots();
  if (phys.length < 2) {
    status("a mix needs two physical filaments", true);
    return;
  }
  if (comps.length < 2) {
    comps = [phys[0], phys[1]];
    ratios = [50, 50];
  }
  const box = $("#mixrows");
  box.replaceChildren();
  comps.forEach((c, i) => box.append(mixRow([c, ratios[i] ?? 0])));
  $("#mixTitle").textContent = slot ? "Edit mixed filament " + slot : "Add mixed filament";
  $("#mixok").textContent = slot ? "Save" : "Add";
  updateMixSum();
  $("#mixdlg").hidden = false;
}

function readMix() {
  return [...document.querySelectorAll("#mixrows .mixrow")].map((r) => [
    Number(r.querySelector("select").value),
    Number(r.querySelector("input").value),
  ]);
}

function updateMixSum() {
  const vals = readMix();
  const sum = vals.reduce((a, [, p]) => a + (Number.isFinite(p) ? p : 0), 0);
  const slots = vals.map(([s]) => s);
  const dup = new Set(slots).size !== slots.length;
  $("#mixsum").textContent = "total " + sum + "%"
    + (sum !== 100 ? " (needs 100)" : "") + (dup ? " · a slot repeats" : "");
  $("#mixok").disabled = vals.length < 2 || sum !== 100 || dup;
}

async function submitMix() {
  const vals = readMix();
  const components = vals.map(([s]) => s);
  const ratios = vals.map(([, p]) => p);
  const r = mixSlot
    ? await call("filament_edit_mixed", { filament_slot: mixSlot, components, ratios })
    : await call("filament_add_mixed", { components, ratios });
  if (r && r.status === "blocked_by_dialog") return;
  $("#mixdlg").hidden = true;
  await afterFilamentChange();
  status(mixSlot ? "mix updated" : "mixed filament added");
}

async function deleteMixed(slot) {
  if (!confirm("Delete filament slot " + slot + "?")) return;
  const r = await call("filament_delete", { filament_slot: slot });
  if (r && r.status === "blocked_by_dialog") return;
  await afterFilamentChange();
}

function bestMatch(list, name) {
  const byName = list.find((p) => p.name === name);
  if (byName) return byName.name;
  const byAlias = list.find((p) => presetLabel(p) === name);
  return byAlias ? byAlias.name : (list[0]?.name || "");
}

async function changePreset(type, name, slot) {
  if (!name) return;
  status("selecting " + name + "…");
  const r = await call("preset_select", type === "filament"
    ? { type, name, filament_slot: slot || 1 }
    : { type, name });
  if (r && r.status === "blocked_by_dialog") return;
  await rpc("app_wait", { for: "idle", timeout_s: 30 }).catch(() => {});
  S.cache = {};
  await boot(false);
  await loadPresetData();
  await loadTarget(true);
  status("preset: " + name);
}

function selectedPreset() {
  const t = S.target;
  const names = t.type === "filament" ? (S.app?.presets?.filaments || []) : [];
  const name = t.type === "process" ? S.app?.presets?.process
    : t.type === "printer" ? S.app?.presets?.printer
    : names[t.slot - 1];
  const list = S.presets[t.type] || [];
  return list.find((p) => p.name === name) || list.find((p) => presetLabel(p) === name) || null;
}

function updateDeleteButton() {
  const p = selectedPreset();
  $("#predel").disabled = !p || (!p.user && !p.project);
}

function savePreset() {
  const p = selectedPreset();
  const name = p ? presetLabel(p) : "preset";
  $("#savename").value = p && p.system ? name + " - Copy" : name;
  $("#savereplace").checked = false;
  $("#savedlg").hidden = false;
  $("#savename").focus();
}

async function doSavePreset() {
  const name = $("#savename").value.trim();
  if (!name) return;
  const args = { type: S.target.type, name, overwrite: $("#savereplace").checked };
  if (S.target.type === "filament") args.filament_slot = S.target.slot;
  try {
    const r = await call("preset_save", args);
    if (r && r.status === "blocked_by_dialog") return;
    $("#savedlg").hidden = true;
    S.cache = {};
    await boot(false);
    await loadPresetData();
    await loadTarget(true);
    status("saved " + name);
  } catch (e) {
    status(e.message, true);
  }
}

async function deletePreset() {
  const p = selectedPreset();
  if (!p) return;
  if (!confirm("Delete the preset \"" + presetLabel(p) + "\"?")) return;
  try {
    await call("preset_delete", { type: S.target.type, name: p.name });
    S.cache = {};
    await boot(false);
    await loadPresetData();
    await loadTarget(true);
    status("deleted " + presetLabel(p));
  } catch (e) {
    status(e.message, true);
  }
}

/* ---------- settings ---------- */

function setTarget(type, slot) {
  if (type === "filament") S.target = { type, slot: slot || 1 };
  else S.target = { type, slot: 1 };
  S.page = null;
  S.search = "";
  $("#search").value = "";
  renderPresets();
  loadTarget(true).catch((e) => status(e.message, true));
}

async function loadTarget(resetPage) {
  const t = S.target;
  const key = targetKey();
  let entry = S.cache[key];
  if (!entry) {
    status("loading settings…");
    const items = [];
    let offset = 0, total = 1;
    while (offset < total) {
      const args = { type: t.type, include_meta: true, limit: 500, offset };
      if (t.type === "filament") args.filament_slot = t.slot;
      const r = await rpc("settings_list", args);
      for (const it of r.items || []) items.push(it);
      total = r.total ?? items.length;
      if (!r.items || !r.items.length || !r.next_offset) break;
      offset += r.items.length;
    }
    const pages = [];
    for (const it of items) {
      const where = String(it.meta?.where || "Other");
      const parts = where.split(" > ");
      it._page = parts[0] || "Other";
      it._group = parts[1] || "";
      if (!pages.includes(it._page)) pages.push(it._page);
    }
    // Orca's tab order first, anything else after it.
    const ORDER = PAGE_ORDER[t.type] || [];
    pages.sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      return a.localeCompare(b);
    });
    entry = { items, pages, saved: new Map(items.map((i) => [i.key, valueText(i.value)])),
              byKey: new Map(items.map((i) => [i.key, i])) };
    S.cache[key] = entry;
  }
  if (resetPage || !S.page || !entry.pages.includes(S.page)) {
    const preferred = t.type === "filament" ? "Filament"
      : t.type === "printer" ? "Basic information"
      : null;
    S.page = (preferred && entry.pages.includes(preferred)) ? preferred : (entry.pages[0] || null);
  }
  renderTabs(entry);
  renderExtruderTabs();
  renderRows();
  updateDeleteButton();
  status("ready");
}

function valueText(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function renderTabs(entry) {
  const root = $("#tabs");
  root.replaceChildren();
  for (const page of entry.pages) {
    root.append(el("button", {
      class: page === S.page && !S.search ? "on" : "",
      text: page,
      onclick: () => { S.page = page; S.search = ""; $("#search").value = ""; renderTabs(entry); renderRows(); },
    }));
  }
}

function modeAllows(mode) {
  if (!mode) return true;
  if (S.mode === "expert") return true;
  if (S.mode === "advanced") return mode === "simple" || mode === "advanced";
  return mode === "simple";
}

function renderRows() {
  const entry = S.cache[targetKey()];
  const root = $("#rows");
  if (!entry) return;
  const q = S.search.trim().toLowerCase();
  let items = entry.items;
  if (q) {
    items = items.filter((it) =>
      (it.meta?.label || it.key).toLowerCase().includes(q) ||
      String(it.meta?.description || "").toLowerCase().includes(q) ||
      it.key.toLowerCase().includes(q));
  } else {
    items = items.filter((it) => it._page === S.page && modeAllows(it.meta?.mode));
  }

  // Orca's Speed page shows each speed or its volumetric alternative, by enable_volumetric_speeds.
  const volItem = entry.byKey?.get("enable_volumetric_speeds");
  const volumetric = String(volItem ? volItem.value : "").toLowerCase() === "true";
  const volKeys = new Set(items.filter((i) => i.key.endsWith("_volumetric_flow")).map((i) => i.key));
  items = items.filter((it) => {
    if (it.key.endsWith("_volumetric_flow")) return volumetric;
    if (volumetric && it.key.endsWith("_speed")) {
      return !volKeys.has(it.key.slice(0, -"_speed".length) + "_volumetric_flow");
    }
    return true;
  });

  root.replaceChildren();
  if (!items.length) {
    root.append(el("div", { class: "muted", text: q ? "No setting matches." : "No settings on this page." }));
    return;
  }
  // Group by `where`'s group, in the order the groups first appear, so a group is never
  // split the way the definition order splits it.
  const groups = new Map();
  for (const it of items) {
    const label = q ? it._page + " > " + it._group : it._group;
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(it);
  }
  for (const [label, rows] of groups) {
    root.append(el("div", { class: "group" }, [el("i"), el("span", { text: label })]));
    for (const it of rows) root.append(settingRow(it, entry));
  }
}

/* The entry a setting edits for the extruder picked in the strip. meta.active is the app's
   own map from extruder to variant index (e.g. [1,3,5,7] for 4 extruders on High Flow). */
function variantIndex(meta, len) {
  const active = meta && meta.active;
  const i = active && active.length ? active[Math.min(S.extruder, active.length - 1)] : S.extruder;
  return Math.max(0, Math.min(i == null ? 0 : i, len - 1));
}

function settingRow(it, entry) {
  const meta = it.meta || {};
  const label = el("label", { class: "slabel" }, [el("span", { text: meta.label || it.key })]);
  label.title = [meta.description, meta.unit ? "[" + meta.unit + "]" : ""].filter(Boolean).join("\n");
  const cell = el("div", { class: "sin" });
  const row = el("div", { class: "srow", "data-key": it.key }, [label, cell]);
  if (meta.type === "string" || meta.type === "strings") row.classList.add("wide");
  const raw = valueText(it.value);
  const parts = raw.split(",");
  const unit = () => { if (meta.unit) cell.append(el("span", { class: "unit", text: meta.unit })); };

  // The app's two markers: a value per extruder, and a value per nozzle volume type.
  if (S.target.type === "filament" && FILAMENT_VARIANT.has(it.key)) {
    label.append(icon("nozzle", "Can be configured per nozzle type"));
  } else if (parts.length > 1) {
    label.append(icon("extruder", "Configured per extruder (edit with T1" + (S.extruders > 1 ? "..T" + S.extruders : "") + ")"));
  }

  if (meta.type === "bool") {
    const input = el("input", { type: "checkbox" });
    input.checked = raw === "true" || raw === "1";
    input.addEventListener("change", () => onEditValue(it, input.checked, entry, row));
    cell.append(input);
  } else if (meta.type === "bools") {
    // One checkbox per extruder, as the app's CheckBox is bound to one index.
    const vec = parts.slice();
    const idx = variantIndex(meta, vec.length);
    const input = el("input", { type: "checkbox" });
    input.checked = vec[idx] === "1" || vec[idx] === "true";
    input.addEventListener("change", () => {
      vec[idx] = input.checked ? "1" : "0";
      onEditValue(it, vec.join(","), entry, row);
    });
    cell.append(input);
  } else if (meta.type === "enum") {
    const input = el("select");
    const values = meta.values || [], labels = meta.labels || [];
    values.forEach((v, i) => input.append(el("option", { value: v, text: labels[i] || v })));
    input.value = raw;
    input.addEventListener("change", () => onEditValue(it, input.value, entry, row));
    cell.append(input);
  } else if (meta.type === "enums") {
    const vec = parts.slice();
    const idx = variantIndex(meta, vec.length);
    const input = el("select");
    const values = meta.values && meta.values.length ? meta.values : [...new Set(vec)];
    const labels = meta.labels || [];
    values.forEach((v, i) => input.append(el("option", { value: v, text: labels[i] || v })));
    input.value = vec[idx];
    input.addEventListener("change", () => {
      vec[idx] = input.value;
      onEditValue(it, vec.join(","), entry, row);
    });
    cell.append(input);
  } else if (parts.length > 1) {
    // A value per extruder. The app shows the field of the extruder picked in its T strip,
    // so this does the same and keeps every other entry intact.
    const vec = parts.slice();
    const idx = variantIndex(meta, vec.length);
    const numeric = meta.type === "ints" || meta.type === "floats";
    const input = el("input", { type: numeric ? "number" : "text", value: (vec[idx] || "").trim() });
    if (numeric) input.setAttribute("step", meta.type === "ints" ? "1" : "any");
    if (meta.min != null) input.setAttribute("min", String(meta.min));
    input.spellcheck = false;
    input.addEventListener("input", () => {
      vec[idx] = input.value.trim();
      onEditValue(it, vec.join(","), entry, row);
    });
    cell.append(input);
    unit();
  } else {
    const numeric = ["int", "float", "ints", "floats"].includes(meta.type);
    const input = el("input", { type: numeric ? "number" : "text" });
    if (numeric) input.setAttribute("step", meta.type === "int" || meta.type === "ints" ? "1" : "any");
    if (meta.min != null) input.setAttribute("min", String(meta.min));
    input.value = raw;
    input.spellcheck = false;
    input.addEventListener("input", () => onEditValue(it, input.value, entry, row));
    cell.append(input);
    unit();
  }

  if (raw !== valueText(entry.saved.get(it.key))) {
    label.append(el("b", { class: "dot", title: "Changed from the saved preset" }));
  }
  return row;
}

function onEditValue(it, value, entry, row) {
  clearTimeout(S.timer);
  const changed = valueText(value) !== valueText(entry.saved.get(it.key));
  const label = row.querySelector(".slabel");
  let dot = label.querySelector(".dot");
  if (changed && !dot) label.append(el("b", { class: "dot", title: "Changed from the saved preset" }));
  if (!changed && dot) dot.remove();
  it.value = value;

  S.timer = setTimeout(async () => {
    try {
      const args = { type: S.target.type, target: "global", values: { [it.key]: value } };
      if (S.target.type === "filament") args.filament_slot = S.target.slot;
      await rpc("settings_set", args);
      status("changed " + (it.meta?.label || it.key));
      // The Speed page swaps its rows when this flips.
      if (it.key === "enable_volumetric_speeds") renderRows();
    } catch (e) {
      status(e.message, true);
    }
  }, 450);
}

/* ---------- wiring ---------- */

$("#refresh").addEventListener("click", () => { S.cache = {}; boot(true); });
$("#file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) importFile(f).catch((err) => status(err.message, true));
  e.target.value = "";
});
$("#slice").addEventListener("click", () => slice().catch((e) => status(e.message, true)));
$("#export").addEventListener("click", () => exportGcode().catch((e) => status(e.message, true)));
$("#shot").addEventListener("click", () => shot().catch((e) => status(e.message, true)));
for (const b of document.querySelectorAll("[data-cam]")) {
  b.addEventListener("click", () => camera(b.dataset.cam).catch((e) => status(e.message, true)));
}
$("#search").addEventListener("input", (e) => {
  S.search = e.target.value;
  renderTabs(S.cache[targetKey()] || { pages: [] });
  renderRows();
});
$("#mode").addEventListener("change", (e) => {
  S.mode = e.target.value;
  renderRows();
});
$("#presave").addEventListener("click", savePreset);
$("#savecancel").addEventListener("click", () => { $("#savedlg").hidden = true; });
$("#saveok").addEventListener("click", () => doSavePreset());
$("#savename").addEventListener("keydown", (e) => { if (e.key === "Enter") doSavePreset(); });
$("#predel").addEventListener("click", () => deletePreset());
$("#mixaddrow").addEventListener("click", () => {
  const used = readMix().map(([s]) => s);
  const next = physicalSlots().find((s) => !used.includes(s)) ?? physicalSlots()[0];
  $("#mixrows").append(mixRow([next, 0]));
  updateMixSum();
});
$("#mixok").addEventListener("click", () => submitMix().catch((e) => status(e.message, true)));
$("#mixcancel").addEventListener("click", () => { $("#mixdlg").hidden = true; });

boot(true);
