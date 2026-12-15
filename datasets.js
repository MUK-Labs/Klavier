import { datasetLink, datasetRequest, datasetURL, fetchDataset, maxBytes } from "./dataset.mjs";

const $ = id => document.getElementById(id);
const dialog = $("datasets");

function message(text = "", error = false) {
  $("datasetMessage").hidden = !text;
  $("datasetMessage").setAttribute("role", error ? "alert" : "status");
  $("datasetMessage").textContent = text;
}

export class Datasets {
  data = null;
  index = -1;
  job = 0;
  revision = 0;

  constructor(worker, app) {
    this.worker = worker;
    this.app = app;
    $("datasetsButton").onclick = () => this.open("open");
    $("datasetsDone").onclick = () => dialog.close();
    dialog.onclose = () => {
      if (dialog.open) return;
      this.cancel();
      this.revision++;
      this.choices = [];
      this.sharedScore = null;
      this.options = null;
      $("datasetChoices").replaceChildren();
      $("datasetURL").value = $("researchLink").value = "";
      $("datasetTitle").value = $("datasetDescription").value = "";
      $("datasetScoreLabel").textContent = "";
    };
    for (const mode of ["open", "export", "share"]) {
      $(mode + "Mode").onclick = () => this.open(mode);
    }
    for (const [button, input] of [["openDataset", "datasetFile"], ["openMidi", "performanceFiles"]]) {
      $(button).onclick = () => $(input).click();
      $(input).onchange = e => {
        this.openFiles([...e.target.files]);
        e.target.value = "";
      };
    }
    document.addEventListener("dragover", event => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if ($("datasetDrop").contains(event.target)) $("datasetDrop").classList.add("dragging");
    });
    $("datasetDrop").ondragleave = () => $("datasetDrop").classList.remove("dragging");
    document.addEventListener("drop", event => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      $("datasetDrop").classList.remove("dragging");
      if (this.app.available()) this.openFiles([...event.dataTransfer.files]);
    });
    $("datasetRemote").onsubmit = event => {
      event.preventDefault();
      this.remote(() => ({ url: datasetURL($("datasetURL").value.trim(), location), take: 1 }));
    };
    $("datasetTake").onchange = event => this.select(Number(event.target.value));
    $("datasetClose").onclick = () => {
      this.app.timeline();
      if (this.index >= 0) this.app.clear();
      this.data = null;
      this.url = null;
      $("datasetBar").hidden = true;
      $("datasetTake").replaceChildren();
      $("datasetName").textContent = $("datasetSource").textContent = "";
    };
    $("datasetShare").onclick = () => this.open("share");
    $("copyDatasetLink").onclick = async () => {
      const field = $("researchLink");
      try {
        await navigator.clipboard.writeText(field.value);
        message("Link copied.");
      } catch {
        field.select();
        message("Copy the selected link using your keyboard.");
      }
    };
    $("datasetChoices").onchange = () => this.count();
    for (const id of ["datasetAll", "datasetNone"]) {
      $(id).onclick = () => {
        for (const { box } of this.choices) box.checked = id === "datasetAll";
        this.count();
      };
    }
    $("datasetExport").onsubmit = event => {
      event.preventDefault();
      const shared = $("datasetUseScore").checked && this.sharedScore;
      const dataset = {
        title: $("datasetTitle").value.trim(), version: $("datasetVersion").value.trim(),
        description: $("datasetDescription").value.trim(),
        takes: this.choices.filter(c => c.box.checked).map(({ take }) => {
          const { title, events, settings, scoreReference } = take;
          // Each take gets its own alignment, even when it shares a score.
          return { title, events, settings, scoreReference: scoreReference || shared || null };
        }),
      };
      this.run(async () => ({ operation: "export", dataset }));
    };
    window.addEventListener("hashchange", () => this.fromLink());
  }

  fromLink() {
    if (!this.app.available()) return;
    const local = location.hash === "#open";
    if (!local && !new URLSearchParams(location.hash.slice(1)).has("dataset")) return;
    const page = new URL(location.href);
    // Keep signed download URLs out of subsequent navigation and page reloads.
    history.replaceState(null, "", location.pathname + location.search);
    if (local) return this.open("open");
    this.remote(() => datasetRequest(page));
  }

  open(mode) {
    this.cancel();
    this.revision++;
    this.app.stop();
    message();
    $("shareMode").hidden = !this.url;
    for (const [tab, panel] of [["open", "datasetOpen"], ["export", "datasetExport"], ["share", "datasetLink"]]) {
      $(tab + "Mode").setAttribute("aria-pressed", String(mode === tab));
      $(panel).hidden = mode !== tab;
    }
    if (!dialog.open) dialog.showModal();
    if (mode === "export") this.list(this.revision);
    if (mode === "share") {
      $("researchLink").value = datasetLink(location.href, this.url, Math.max(1, this.index + 1), this.app.comparing());
    }
  }

  openFiles(files) {
    if (!files.length) return;
    this.open("open");
    this.run(async () => {
      if (files.length > 256 || files.reduce((total, f) => total + f.size, 0) > maxBytes) {
        throw Error("Choose up to 256 takes totalling at most 32 MiB.");
      }
      if (files.every(f => /\.(midi?|json)$/i.test(f.name))) {
        return { operation: "takes", files: await Promise.all(files.map(async file =>
          ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }))) };
      }
      if (files.length !== 1) throw Error("Choose one .klavier dataset or a group of MIDI or session JSON files.");
      return { operation: "open", bytes: new Uint8Array(await files[0].arrayBuffer()) };
    });
  }

  remote(request) {
    this.open("open");
    this.run(async signal => {
      const options = request();
      message("Downloading from " + new URL(options.url).host + "…");
      const bytes = await fetchDataset(options.url, signal);
      return { operation: "open", bytes, options };
    });
  }

  cancel() {
    this.controller?.abort();
    this.controller = null;
    this.job++;
  }

  async run(prepare) {
    this.cancel();
    const id = this.job;
    this.controller = new AbortController();
    message("Preparing dataset…");
    $("exportDataset").disabled = true;
    try {
      if (this.failure) throw Error(this.failure);
      const { options, ...payload } = await prepare(this.controller.signal);
      if (id !== this.job) return;
      this.options = options;
      this.exportTitle = payload.dataset?.title;
      message(this.exportTitle ? "Packaging takes…" : "Checking dataset…");
      const buffers = payload.files?.map(f => f.bytes.buffer) ?? (payload.bytes ? [payload.bytes.buffer] : []);
      this.worker.postMessage({ type: "dataset", id, ...payload }, buffers);
    } catch (error) {
      this.receive({ id, error: error.message });
    }
  }

  fail(reason) {
    this.failure = reason;
    if (this.controller) this.receive({ id: this.job, error: reason });
  }

  receive({ id, error, result }) {
    if (id !== this.job || !dialog.open) return;
    this.cancel();
    if (!$("datasetExport").hidden) this.count();
    if (error) return message(error, true);
    if (this.exportTitle) {
      const name = this.exportTitle.replace(/[^\p{L}\p{N}_ -]/gu, "-").slice(0, 100);
      this.app.download(name + ".klavier", result, "application/zip");
      message("Dataset exported. The original files are unchanged.");
      return;
    }
    const { take = 1, url, compare } = this.options ?? {};
    if (take > result.takes.length) return message("This dataset has no take " + take + ".", true);
    if (!this.app.available()) return message("Stop recording before opening a dataset.", true);
    this.app.timeline();
    this.index = -1;
    this.data = result;
    this.url = url;
    this.options = null;
    this.id = crypto.randomUUID();
    $("datasetName").textContent = result.title + " · v" + result.version;
    $("datasetSource").textContent = [url ? new URL(url).host : "Local file", "Source read-only", result.description]
      .filter(Boolean).join(" · ");
    $("datasetShare").hidden = !url;
    $("datasetTake").replaceChildren(new Option("Choose a dataset take", "", false, false),
      ...result.takes.map((t, i) => new Option((i + 1) + " / " + result.takes.length + " · " + t.title, i)));
    $("datasetTake").options[0].disabled = true;
    $("datasetBar").hidden = false;
    dialog.close();
    this.select(take - 1);
    if (compare) $("compareTab").click();
  }

  select(index) {
    this.app.timeline();
    this.app.load(this.data.takes[index]);
    this.index = index;
    $("datasetTake").value = index;
    $("saveButton").textContent = "Save local copy";
  }

  // Edited snapshots live only in this tab. The source and IndexedDB stay separate.
  leave() {
    if (this.index < 0) return;
    const take = this.app.current();
    this.data.takes[this.index] = take;
    $("datasetTake").options[this.index + 1].textContent =
      (this.index + 1) + " / " + this.data.takes.length + " · " + take.title;
    this.index = -1;
    $("datasetTake").value = "";
    $("saveButton").textContent = "Save now";
  }

  comparisonTakes() {
    return this.data.takes.map((t, i) => ({
      ...(i === this.index ? this.app.current() : t), id: this.id + "-" + i,
    }));
  }

  async list(revision) {
    const current = this.app.current();
    const active = this.index >= 0 ? this.data : null;
    $("datasetTitle").value = active?.title || current?.title || "Performance study";
    $("datasetVersion").value = active?.version ?? "1";
    $("datasetDescription").value = active?.description ?? "";
    this.sharedScore = null;
    $("datasetUseScore").checked = false;
    if (current?.scoreReference) {
      const { score, first, last } = current.scoreReference;
      this.sharedScore = { score, first, last };
      $("datasetScoreLabel").textContent = "Attach " + score.name + " to selected takes without a score";
    }
    this.choices = [];
    const list = $("datasetChoices");
    list.replaceChildren();
    const add = (take, origin, selected) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = selected;
      const title = document.createElement("span"), detail = document.createElement("small");
      title.textContent = take.title;
      detail.textContent = origin + " · " + take.events.length + " events" +
        (take.scoreReference ? " · " + take.scoreReference.score.name : "");
      label.append(box, title, detail);
      list.append(label);
      this.choices.push({ box, take });
    };
    if (current && this.index < 0) add(current, "Timeline", true);
    this.data?.takes.forEach((take, i) => add(i === this.index ? current : take,
      i === this.index ? "Dataset · Timeline" : "Dataset", this.index >= 0));
    this.count();
    const saved = await this.app.saved().catch(() => null);
    if (this.revision !== revision) return;
    if (!saved) message("Saved sessions unavailable. You can still export open takes.", true);
    for (const take of saved ?? []) {
      if (take.id !== current?.id) add(take, "Saved · " + new Date(take.createdAt).toLocaleString(), false);
    }
    if (!this.choices.length) list.textContent = "Record a take, open a dataset or try the demo first.";
    this.count();
  }

  count() {
    const n = this.choices.filter(c => c.box.checked).length;
    $("datasetScoreOption").hidden = !this.sharedScore || !this.choices.some(c => !c.take.scoreReference);
    $("exportDataset").disabled = !n || !!this.controller;
    $("exportDataset").textContent = n ? "Export dataset · " + n + (n === 1 ? " take" : " takes") : "Export dataset";
  }
}
