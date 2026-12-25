(() => {
  const $ = (id) => document.getElementById(id);
  const el = {
    status: $("status"), notices: $("notices"), drop: $("drop"), file: $("file"),
    dropEmpty: $("dropEmpty"), viewer: $("viewer"), photo: $("photo"), heat: $("heat"), scan: $("scan"),
    stageBar: $("stageBar"), viewPhoto: $("viewPhoto"), viewHeat: $("viewHeat"),
    strengthWrap: $("strengthWrap"), strength: $("strength"), again: $("again"),
    resEmpty: $("resEmpty"), resBusy: $("resBusy"), resDone: $("resDone"), resError: $("resError"),
    legend: $("legend"), chip: $("chip"), chipText: $("chipText"), title: $("title"),
    ringFg: $("ringFg"), pct: $("pct"), doubt: $("doubt"), what: $("what"), todo: $("todo"), bars: $("bars"),
    errTitle: $("errTitle"), errMsg: $("errMsg"), retry: $("retry"),
    recent: $("recent"), recentList: $("recentList"), clear: $("clear"),
  };

  const RING = 213.6;
  const MAX_BYTES = 12 * 1024 * 1024;
  const HISTORY_KEY = "helio.recent.v1";

  /* What each condition means, in plain language. Matched by keywords in the class name. */
  const KNOWLEDGE = [
    { key: "clean", name: "Clean", chip: "Healthy", tone: "good",
      what: "No dirt, covering or damage found. The surface looks intact and clear.",
      todo: "Nothing to do right now. Check again after the next dusty spell or storm." },
    { key: "dust", name: "Dusty", chip: "Needs cleaning", tone: "warn",
      what: "A film of dust is sitting on the glass and cutting the light that reaches the cells.",
      todo: "Schedule a cleaning. Use a soft brush or low-pressure water in the early morning, when the panel is cool." },
    { key: "bird", name: "Bird droppings", chip: "Needs cleaning", tone: "warn",
      what: "Droppings are shading part of the panel. Even a small patch can create a hot spot in the cell underneath.",
      todo: "Clean it soon with water and a soft cloth. Do not scrape it off dry, as that can scratch the glass." },
    { key: "snow", name: "Snow covered", chip: "Blocked by snow", tone: "info",
      what: "Snow is covering the surface, so almost no light is reaching the cells.",
      todo: "Let it melt, or clear it gently with a soft roof rake. Avoid scraping or hot water on cold glass." },
    { key: "electric", name: "Electrical damage", chip: "Needs repair", tone: "bad",
      what: "Burn marks, discoloured cells or browning point to a hot spot or a wiring fault.",
      todo: "Switch the string off if you can do so safely and have a qualified technician inspect it. Do not touch the damaged area." },
    { key: "physical", name: "Physical damage", chip: "Needs repair", tone: "bad",
      what: "The glass or frame looks cracked, chipped or broken.",
      todo: "Arrange a repair or replacement. Cracked glass lets moisture in, and the damage spreads over time." },
  ];
  const GENERIC = { name: null, chip: "Result", tone: "neutral",
    what: "This is the condition the model matched most closely.",
    todo: "Check the panel in person to confirm." };

  function know(label) {
    const k = String(label).toLowerCase();
    const hit = KNOWLEDGE.find((x) => k.includes(x.key));
    const base = hit || GENERIC;
    return { ...base, name: hit ? hit.name : prettify(label) };
  }
  function prettify(s) {
    const t = String(s).replace(/[-_]+/g, " ").trim().toLowerCase();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  let objectUrl = null;
  let hasHeat = false;
  let busy = false;
  let lastFile = null;

  /* ---------- status ---------- */
  async function loadStatus() {
    try {
      const r = await fetch("/api/status");
      const s = await r.json();
      el.notices.innerHTML = "";
      if (s.ready) {
        setStatus("ready", "Model ready");
        buildLegend(s.classes);
        if (!s.labels_from_file) {
          notice("<code>class_names.txt</code> was not found in the <code>model</code> folder, so Helio is using the default label order. Copy the file over to be sure the names match.");
        }
      } else if (s.error && s.error !== "missing") {
        setStatus("failed", "Model failed to load");
        notice("The model file is there but would not load. Check the terminal for the reason; a TensorFlow version that is older than the one used on Kaggle is the usual cause.");
        buildLegend();
      } else {
        setStatus("missing", "Model not added yet");
        notice("Save <code>my_model1.keras</code> and <code>class_names.txt</code> in the <code>model</code> folder. You do not need to restart; the next scan will pick them up.");
        buildLegend();
      }
    } catch {
      setStatus("failed", "Server not reachable");
      buildLegend();
    }
  }
  function setStatus(state, text) {
    el.status.dataset.state = state;
    el.status.querySelector("span").textContent = text;
  }
  function notice(html) {
    const d = document.createElement("div");
    d.className = "notice";
    d.innerHTML = html;
    el.notices.appendChild(d);
  }
  function buildLegend() {
    el.legend.innerHTML = "";
    KNOWLEDGE.forEach((k) => {
      const li = document.createElement("li");
      li.dataset.tone = k.tone;
      li.innerHTML = `<i class="dot" style="color:var(--tone)"></i><div><b>${k.name}</b><span>${k.what}</span></div>`;
      el.legend.appendChild(li);
    });
  }

  /* ---------- panels ---------- */
  function show(which) {
    el.resEmpty.hidden = which !== "empty";
    el.resBusy.hidden = which !== "busy";
    el.resDone.hidden = which !== "done";
    el.resError.hidden = which !== "error";
  }

  /* ---------- file handling ---------- */
  el.drop.addEventListener("click", () => { if (!el.drop.classList.contains("has-photo")) el.file.click(); });
  el.drop.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !el.drop.classList.contains("has-photo")) { e.preventDefault(); el.file.click(); }
  });
  el.file.addEventListener("change", () => { if (el.file.files[0]) handle(el.file.files[0]); el.file.value = ""; });
  ["dragenter", "dragover"].forEach((t) => el.drop.addEventListener(t, (e) => { e.preventDefault(); el.drop.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach((t) => el.drop.addEventListener(t, (e) => { e.preventDefault(); el.drop.classList.remove("is-over"); }));
  el.drop.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) handle(f); });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => e.preventDefault());
  window.addEventListener("paste", (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith("image/"));
    if (item) handle(item.getAsFile());
  });
  el.again.addEventListener("click", reset);
  el.retry.addEventListener("click", () => { if (lastFile) handle(lastFile); else reset(); });

  function reset() {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null; lastFile = null; hasHeat = false;
    el.photo.removeAttribute("src");
    el.heat.removeAttribute("src");
    el.heat.classList.remove("on");
    el.viewer.hidden = true;
    el.dropEmpty.hidden = false;
    el.drop.classList.remove("has-photo");
    el.stageBar.hidden = true;
    el.scan.hidden = true;
    show("empty");
  }

  async function handle(file) {
    if (busy) return;
    if (!file.type.startsWith("image/")) return fail("That is not an image", "Choose a JPG, PNG or WebP photo of a solar panel.");
    if (file.size > MAX_BYTES) return fail("That image is too large", "Choose a photo under 12 MB.");

    lastFile = file;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(file);
    el.photo.src = objectUrl;
    el.heat.classList.remove("on");
    el.heat.removeAttribute("src");
    hasHeat = false;
    el.dropEmpty.hidden = true;
    el.viewer.hidden = false;
    el.drop.classList.add("has-photo");
    el.stageBar.hidden = false;
    setView("photo");
    el.viewHeat.disabled = true;
    el.scan.hidden = false;
    show("busy");
    busy = true;

    const t0 = performance.now();
    try {
      const fd = new FormData();
      fd.append("image", file, file.name || "panel.jpg");
      const [res] = await Promise.all([fetch("/api/predict", { method: "POST", body: fd }), wait(900)]);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.error === "model_missing") { setStatus("missing", "Model not added yet"); return fail("The model is not there yet", data.message); }
        return fail("That scan did not work", data.message || "The server returned an error. Check the terminal for details.");
      }
      setStatus("ready", "Model ready");
      render(data);
      saveHistory(file, data);
    } catch {
      fail("Cannot reach Helio", "Make sure python app.py is still running in your terminal, then try again.");
    } finally {
      busy = false;
      el.scan.hidden = true;
    }
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  function fail(title, msg) {
    el.scan.hidden = true;
    el.errTitle.textContent = title;
    el.errMsg.textContent = msg;
    show("error");
  }

  /* ---------- result ---------- */
  function render(d) {
    const k = know(d.label);
    const pct = Math.round(d.confidence * 100);

    el.resDone.dataset.tone = k.tone;
    el.chip.dataset.tone = k.tone;
    el.chipText.textContent = k.chip;
    el.title.textContent = k.name;
    el.what.textContent = k.what;
    el.todo.textContent = k.todo;
    el.pct.textContent = pct;

    // low confidence / close call
    const second = d.scores[1];
    let doubt = "";
    if (d.confidence < 0.6) {
      doubt = "Helio is not very sure about this one. Try a closer, evenly lit photo of a single panel.";
    } else if (second && d.confidence - second.p < 0.15) {
      doubt = `Close call between ${know(d.label).name.toLowerCase()} and ${know(second.label).name.toLowerCase()}. A second photo from another angle would help.`;
    }
    el.doubt.hidden = !doubt;
    el.doubt.textContent = doubt;

    // bars
    el.bars.innerHTML = "";
    d.scores.forEach((s, i) => {
      const li = document.createElement("li");
      li.className = "bar" + (i === 0 ? " lead" : "");
      li.innerHTML = `<span class="name">${know(s.label).name}</span><span class="val">${fmt(s.p)}</span><div class="track"><div class="fill"></div></div>`;
      el.bars.appendChild(li);
    });

    show("done");
    el.ringFg.style.strokeDashoffset = RING;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.ringFg.style.strokeDashoffset = RING * (1 - d.confidence);
      [...el.bars.querySelectorAll(".fill")].forEach((f, i) => { f.style.width = Math.max(d.scores[i].p * 100, 0.6) + "%"; });
    }));

    // heatmap
    if (d.heatmap) {
      el.heat.src = d.heatmap;
      hasHeat = true;
      el.viewHeat.disabled = false;
      el.viewHeat.title = "";
    } else {
      el.viewHeat.disabled = true;
      el.viewHeat.title = "No heatmap for this model";
    }
  }
  function fmt(p) { return p < 0.001 ? "<0.1%" : (p * 100).toFixed(p < 0.1 ? 1 : 0) + "%"; }

  /* ---------- heatmap toggle ---------- */
  function setView(v) {
    const heat = v === "heat" && hasHeat;
    el.viewPhoto.classList.toggle("on", !heat);
    el.viewHeat.classList.toggle("on", heat);
    el.viewPhoto.setAttribute("aria-pressed", String(!heat));
    el.viewHeat.setAttribute("aria-pressed", String(heat));
    el.heat.classList.toggle("on", heat);
    el.strengthWrap.hidden = !heat;
  }
  el.viewPhoto.addEventListener("click", () => setView("photo"));
  el.viewHeat.addEventListener("click", () => setView("heat"));
  el.strength.addEventListener("input", () => el.heat.style.setProperty("--heat", el.strength.value / 100));
  el.heat.style.setProperty("--heat", el.strength.value / 100);

  /* ---------- recent scans ---------- */
  function readHistory() { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } }
  function writeHistory(list) { try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch { /* storage full or blocked */ } }

  async function thumb(file) {
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return "";
    const c = document.createElement("canvas");
    c.width = c.height = 124;
    const s = Math.min(bmp.width, bmp.height);
    c.getContext("2d").drawImage(bmp, (bmp.width - s) / 2, (bmp.height - s) / 2, s, s, 0, 0, 124, 124);
    return c.toDataURL("image/jpeg", 0.7);
  }
  async function saveHistory(file, d) {
    const k = know(d.label);
    const list = readHistory();
    list.unshift({ img: await thumb(file), name: k.name, tone: k.tone, pct: Math.round(d.confidence * 100), t: Date.now() });
    writeHistory(list.slice(0, 8));
    renderHistory();
  }
  function renderHistory() {
    const list = readHistory();
    el.recent.hidden = list.length === 0;
    el.recentList.innerHTML = "";
    list.forEach((h) => {
      const li = document.createElement("li");
      li.dataset.tone = h.tone;
      li.innerHTML = `${h.img ? `<img src="${h.img}" alt="">` : "<div></div>"}<div><b>${h.name}</b><span class="tag"><i class="dot"></i>${h.pct}% sure, ${ago(h.t)}</span></div>`;
      el.recentList.appendChild(li);
    });
  }
  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    return `${Math.round(h / 24)} d ago`;
  }
  el.clear.addEventListener("click", () => { writeHistory([]); renderHistory(); });

  /* ---------- go ---------- */
  buildLegend();
  show("empty");
  renderHistory();
  loadStatus();
})();
