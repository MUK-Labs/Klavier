import { blindRound } from "./variations.mjs";

const $ = id => document.getElementById(id);

export class BlindTest {
  constructor({ pick, stop, back }) {
    this.pick = pick;
    this.stop = stop;
    $("blindNew").onclick = () => this.configure(this.cells);
    $("blindBack").onclick = back;
    $("blindCancel").onclick = () => $("blindDialog").close();
    $("blindAll").onclick = () => this.selectAll(true);
    $("blindNone").onclick = () => this.selectAll(false);
    $("blindForm").oninput = () => this.validate();
    $("blindForm").onsubmit = event => {
      event.preventDefault();
      if (this.validate()) this.start();
    };
    $("blindReveal").onclick = () => this.reveal();
  }

  get active() { return !$("blindView").hidden; }

  configure(cells) {
    this.stop();
    if (this.cells !== cells) {
      this.cells = cells;
      this.original = cells.find(cell => cell.original);
      const choices = $("blindChoices");
      choices.replaceChildren();
      this.options = cells.filter(cell => !cell.original).map(cell => {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = true;
        label.append(box, cell.label);
        choices.append(label);
        return { box, cell };
      });
      $("blindCount").value = Math.min(4, this.options.length);
      $("blindPool").open = false;
    }
    this.validate();
    $("blindDialog").showModal();
  }

  selectAll(checked) {
    for (const { box } of this.options) box.checked = checked;
    this.validate();
  }

  validate() {
    this.eligible = this.options.filter(option => option.box.checked).map(option => option.cell);
    const policy = $("blindOriginal").value;
    const max = this.eligible.length + Number(policy === "include");
    $("blindPoolCount").textContent = this.eligible.length + " of " + this.options.length;
    $("blindCount").max = max;
    $("blindRule").textContent = {
      random: "The original has a 50% chance of taking one of the sample slots.",
      include: "One of the sample slots is reserved for the original.",
      exclude: "Every sample is drawn from the eligible variations.",
    }[policy];
    const valid = max > 0 && $("blindCount").validity.valid;
    $("blindError").hidden = valid;
    $("blindError").textContent = max === 0 ? "Select at least one eligible variation." :
      max === 1 ? "Choose one sample or select more variations." :
      `Choose 1 to ${max} samples or select more variations.`;
    $("blindStart").disabled = !valid;
    return valid;
  }

  start() {
    this.samples = blindRound(this.eligible, this.original, $("blindCount").valueAsNumber, $("blindOriginal").value);
    $("blindDialog").close();
    $("blindInstructions").textContent = "Choose a letter to listen. Play the samples in any order.";
    $("blindReveal").hidden = false;
    const list = $("blindSamples");
    list.replaceChildren();
    // Nothing identifying a cell goes into the listening buttons before reveal.
    for (const sample of this.samples) {
      const button = document.createElement("button");
      button.className = "blind-sample";
      button.setAttribute("aria-label", "Sample " + sample.letter);
      button.setAttribute("aria-pressed", "false");
      button.innerHTML = `<strong>${sample.letter}</strong><span aria-hidden="true">▶</span>`;
      button.onclick = () => this.select(sample, true);
      list.append(button);
      sample.button = button;
    }
    this.setView(true);
    this.select(this.samples[0], false);
    $("blindTitle").focus();
  }

  setView(open) {
    $("gridView").hidden = open;
    $("blindView").hidden = !open;
    $("gridTab").setAttribute("aria-pressed", String(!open));
    document.body.classList.toggle("in-blind", open);
  }

  select(sample, play) {
    if (this.current) {
      this.current.button.setAttribute("aria-pressed", "false");
      this.current.button.querySelector("span").textContent = "▶";
    }
    this.current = sample;
    // Leave all letters visually equal until the listener makes a choice.
    sample.button.setAttribute("aria-pressed", String(play));
    this.pick(sample.cell, play);
  }

  transport(player, output, pending) {
    if (player.active) this.current.button.setAttribute("aria-pressed", "true");
    this.current.button.querySelector("span").textContent = player.playing ? "Ⅱ" : pending ? "…" : "▶";
    $("blindHint").textContent = !output ? "Choose a MIDI output to listen." :
      "Space pauses or resumes playback. Esc stops it.";
  }

  reveal() {
    for (const { cell, button, letter } of this.samples) {
      const answer = document.createElement("small");
      answer.textContent = cell.label;
      button.append(answer);
      button.setAttribute("aria-label", "Sample " + letter + ", " + cell.label);
    }
    const original = this.samples.find(sample => sample.cell.original);
    $("blindInstructions").textContent = original ?
      `Sample ${original.letter} is the original recording.` : "The original recording was not included.";
    $("blindReveal").hidden = true;
    $("blindTitle").focus();
  }

  end() {
    this.setView(false);
    $("blindSamples").replaceChildren();
    this.samples = this.current = null;
  }

  reset() {
    if (this.active) this.end();
    $("blindChoices").replaceChildren();
    this.cells = this.options = this.eligible = this.original = null;
  }
}
