"use strict";

const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, kids = []) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else n.setAttribute(k, v);
  }
  for (const kid of kids) n.append(kid);
  return n;
};

const state = {
  type: "process",
  page: null,
  pages: [],
  lastGcode: null,
  settingsTimer: null,
};

/* ---------- transport ---------- */

async function rpc(name, args = {}) {
  const res = await fetch("/api/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, arguments: args }),
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error("HTTP " + res.status);
  }
  if (!res.ok) throw new Error(body.error || "HTTP " + res.status);
  if (!body.ok) throw new Error(body.error || "call failed");
  return body.result;
}

function status(text, bad) {
  const s = $("#status");
  s.textContent = text;
  s.style.color = bad ? "#e06c75" : "";
}

function showDialog(dialogs, job) {
  const list = dialogs || [];
  if (!list.length) return;
  const d = list[0];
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

async function call(name, args = {}) {
  const payload = await rpc(name, args);
  if (payload && payload.status === "blocked_by_dialog") {
    showDialog(payload.dialogs, payload.job);
    return payload;
  }
  return payload;
}

/* ---------- boot ---------- */

async function boot(full = true) {
  try {
    const info = await rpc("app_state", {});
    $("#version").textContent = info.version ? "v" + info.version : "";
    status(info.ready ? "ready" : "starting…");
    if (info.dialogs && info.dialogs.length) showDialog(info.dialogs);
    await loadObjects();
    if (full) await loadPages();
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
      const size = (o.bbox?.size || o.size || []).map((v) => (Math.round(v * 10) / 10)).join(" x ");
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
  const r = await call("plate_slice", { plates: "current", timeout_s: 1200 });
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
  const rows = [
    ["Time", plate.time],
    ["Filament", plate.filament_g + " g / " + plate.filament_m + " m"],
    ["Layers", String(plate.layers)],
    ["Height", plate.max_z + " mm"],
  ];
  for (const [k, v] of rows) {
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
    state.lastGcode = name;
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
  const st = await rpc("app_state", {});
  if (st.window && st.window.minimized) {
    await rpc("window_set", { state: "normal" });
    await rpc("app_wait", { for: "idle", timeout_s: 20 }).catch(() => {});
  }
  const name = "view-" + Date.now() + ".png";
  const r = await call("window_screenshot", {
    target: "canvas", save_path: name, overwrite: true, include_image: false,
  });
  if (r && r.status === "blocked_by_dialog") return;
  const img = $("#preview");
  img.src = "/api/file/" + encodeURIComponent(name) + "?v=" + Date.now();
  status("view updated");
}

async function camera(view) {
  await rpc("view_set", { camera: view });
  await shot();
}

/* ---------- settings ---------- */

async function loadPages() {
  const r = await rpc("settings_list_pages", { type: state.type });
  state.pages = r.pages || [];
  const sel = $("#page");
  sel.replaceChildren();
  for (const p of state.pages) {
    sel.append(el("option", { value: p.page, text: p.page + " (" + (p.groups || []).reduce((a, g) => a + g.settings, 0) + ")" }));
  }
  state.page = state.pages.length ? state.pages[0].page : null;
  if (state.page) {
    sel.value = state.page;
    await loadSettings();
  } else {
    $("#rows").replaceChildren();
  }
}

async function loadSettings() {
  if (!state.page) return;
  const root = $("#rows");
  root.replaceChildren(el("div", { class: "muted", text: "loading…" }));
  const r = await rpc("settings_list", { type: state.type, where: state.page });
  root.replaceChildren();
  for (const item of r.items || []) {
    root.append(settingRow(item));
  }
}

function settingRow(item) {
  const meta = item.meta || {};
  const label = el("label", { text: meta.label || item.key });
  if (meta.description) label.append(el("small", { text: meta.description.split("\n")[0].slice(0, 120) }));
  const cell = el("div");
  let input;
  if (meta.type === "bool") {
    input = el("input", { type: "checkbox" });
    input.checked = item.value === true || item.value === "true" || item.value === "1";
    input.addEventListener("change", () => queueSet(item.key, input.checked));
  } else if (meta.type === "enum") {
    input = el("select");
    for (const v of meta.values || []) {
      const i = (meta.values || []).indexOf(v);
      const text = (meta.labels || [])[i] || v;
      input.append(el("option", { value: v, text: text + (v !== text ? " (" + v + ")" : "") }));
    }
    input.value = String(item.value);
    input.addEventListener("change", () => queueSet(item.key, input.value));
  } else {
    input = el("input", { type: "text" });
    if (meta.type === "int" || meta.type === "float" || meta.type === "percent") {
      input.setAttribute("inputmode", meta.type === "int" ? "numeric" : "decimal");
    }
    input.value = item.value === null ? "" : String(item.value);
    if (meta.unit) input.title = meta.label + " (" + meta.unit + ")";
    input.addEventListener("input", () => queueSet(item.key, input.value));
  }
  cell.append(input);
  return el("div", { class: "srow", "data-key": item.key }, [label, cell]);
}

function queueSet(key, value) {
  clearTimeout(state.settingsTimer);
  state.settingsTimer = setTimeout(async () => {
    try {
      const args = { type: state.type, target: "global", values: { [key]: value } };
      if (state.type === "filament") args.filament_slot = 1;
      await rpc("settings_set", args);
      status("changed " + key);
    } catch (e) {
      status(e.message, true);
    }
  }, 450);
}

/* ---------- wiring ---------- */

$("#refresh").addEventListener("click", () => boot(true));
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
for (const b of document.querySelectorAll("[data-type]")) {
  b.addEventListener("click", async () => {
    for (const o of document.querySelectorAll("[data-type]")) o.classList.toggle("on", o === b);
    state.type = b.dataset.type;
    await loadPages().catch((e) => status(e.message, true));
  });
}
$("#page").addEventListener("change", (e) => {
  state.page = e.target.value;
  loadSettings().catch((err) => status(err.message, true));
});

boot(true);
