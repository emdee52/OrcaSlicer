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

const S = {
  app: null,
  target: { type: "process", slot: 1 },
  cache: {},          // "process" | "printer" | "filament:1" -> {items, pages, saved}
  page: null,
  mode: "expert",
  search: "",
  presets: { printer: [], process: [], filament: [] },
  filaments: [],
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
    root.append(box);
  }
  if (!count) root.append(el("div", { class: "muted", text: "No objects. Import a model." }));
  $("#slice").disabled = count === 0;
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
  renderPresets();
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

  // printer
  const printerSel = el("select", { class: "pselect" });
  for (const p of S.presets.printer) {
    printerSel.append(el("option", { value: p.name, text: presetLabel(p) }));
  }
  if (selPrinter) printerSel.value = bestMatch(S.presets.printer, selPrinter);
  printerSel.addEventListener("change", () => changePreset("printer", printerSel.value));
  root.append(el("div", { class: "prow" + (S.target.type === "printer" ? " on" : ""), "data-t": "printer" }, [
    el("button", { class: "plab", text: "Printer", title: "Show the printer's settings", onclick: () => setTarget("printer") }),
    printerSel,
    el("button", { class: "pens", text: "✎", title: "Show the printer's settings", onclick: () => setTarget("printer") }),
  ]));

  // filaments: chips + the active slot's preset
  const chips = el("div", { class: "chips" });
  S.filaments.forEach((f, i) => {
    const slot = f.filament_slot || i + 1;
    const active = S.target.type === "filament" && S.target.slot === slot;
    chips.append(el("button", {
      class: "chip" + (active ? " on" : ""),
      style: "background:" + (f.colour || "#666"),
      title: (f.mixed ? "Mixed " : "") + (f.preset || "filament " + slot),
      text: String(slot),
      onclick: () => setTarget("filament", slot),
    }));
  });
  root.append(chips);

  if (S.target.type === "filament") {
    const slot = S.target.slot;
    const filSel = el("select", { class: "pselect" });
    const targets = S.presets.filament.filter((p) => p.filament_type && S.filaments[slot - 1]
      ? p.filament_type === S.filaments[slot - 1].type || !S.filaments[slot - 1].type
      : true);
    for (const p of targets) filSel.append(el("option", { value: p.name, text: presetLabel(p) }));
    const cur = selFilaments[slot - 1];
    if (cur) filSel.value = bestMatch(targets, cur);
    filSel.addEventListener("change", () => changePreset("filament", filSel.value, slot));
    root.append(el("div", { class: "prow on" }, [
      el("span", { class: "plab", text: "Filament " + slot }),
      filSel,
    ]));
  }

  // process
  const procSel = el("select", { class: "pselect" });
  for (const p of S.presets.process) {
    procSel.append(el("option", { value: p.name, text: presetLabel(p) }));
  }
  if (selProcess) procSel.value = bestMatch(S.presets.process, selProcess);
  procSel.addEventListener("change", () => changePreset("process", procSel.value));
  root.append(el("div", { class: "prow" + (S.target.type === "process" ? " on" : ""), "data-t": "process" }, [
    el("button", { class: "plab", text: "Process", title: "Show the process's settings", onclick: () => setTarget("process") }),
    procSel,
    el("button", { class: "pens", text: "✎", title: "Show the process's settings", onclick: () => setTarget("process") }),
  ]));

  updateDeleteButton();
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
    const ORDER = ["Quality", "Strength", "Speed", "Support", "Multimaterial", "Others"];
    pages.sort((a, b) => {
      const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.localeCompare(b);
    });
    entry = { items, pages, saved: new Map(items.map((i) => [i.key, valueText(i.value)])) };
    S.cache[key] = entry;
  }
  if (resetPage || !S.page || !entry.pages.includes(S.page)) {
    const preferred = t.type === "filament" ? "Filament"
      : t.type === "printer" ? "Basic information"
      : null;
    S.page = (preferred && entry.pages.includes(preferred)) ? preferred : (entry.pages[0] || null);
  }
  renderTabs(entry);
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

function settingRow(it, entry) {
  const meta = it.meta || {};
  const label = el("label", { class: "slabel" }, [
    el("span", { text: meta.label || it.key }),
  ]);
  if (meta.description) label.title = meta.description;
  const cell = el("div", { class: "sin" });
  let input;
  let isBool = false, isEnum = false, isVector = false;

  if (meta.type === "bool") {
    isBool = true;
    input = el("input", { type: "checkbox" });
    input.checked = it.value === true || it.value === "true" || it.value === "1";
    input.addEventListener("change", () => onEdit(it, input.checked, entry, row));
  } else if (meta.type === "enum") {
    isEnum = true;
    input = el("select");
    const values = meta.values || [];
    const labels = meta.labels || [];
    values.forEach((v, i) => input.append(el("option", { value: v, text: labels[i] || v })));
    input.value = String(it.value);
    input.addEventListener("change", () => onEdit(it, input.value, entry, row));
  } else {
    isVector = /s$/.test(meta.type || "");
    input = el("input", { type: "text" });
    if (meta.type === "int" || meta.type === "float" || meta.type === "percent") {
      input.setAttribute("inputmode", meta.type === "int" ? "numeric" : "decimal");
    }
    input.value = valueText(it.value);
    input.spellcheck = false;
    input.addEventListener("input", () => onEdit(it, input.value, entry, row));
  }
  cell.append(input);
  if (meta.unit) cell.append(el("span", { class: "unit", text: meta.unit }));
  const row = el("div", { class: "srow" + (isVector ? " vector" : ""), "data-key": it.key }, [label, cell]);

  const dot = el("b", { class: "dot", title: "Changed from the saved preset" });
  if (valueText(it.value) !== valueText(entry.saved.get(it.key))) label.append(dot);
  return row;
}

function onEdit(it, value, entry, row) {
  clearTimeout(S.timer);
  const changed = valueText(value) !== valueText(entry.saved.get(it.key));
  const label = row.querySelector(".slabel");
  let dot = label.querySelector(".dot");
  if (changed && !dot) label.append(el("b", { class: "dot", title: "Changed from the saved preset" }));
  if (!changed && dot) dot.remove();

  S.timer = setTimeout(async () => {
    try {
      const args = { type: S.target.type, target: "global", values: { [it.key]: value } };
      if (S.target.type === "filament") args.filament_slot = S.target.slot;
      await rpc("settings_set", args);
      status("changed " + (it.meta?.label || it.key));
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

boot(true);
