// Optional integration test. Requires Playwright, Chromium and the app's Python CDN.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: "http://127.0.0.1:" + server.address().port + "/", close: () => server.close() };
}

async function test() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  const app = await serve((req, res) => {
    const file = new URL(req.url, "http://localhost").pathname.slice(1) || "index.html";
    if (!/^[\w.-]+\.(?:html|css|m?js|py|musicxml)$/.test(file)) return res.writeHead(404).end();
    const type = { html: "text/html", css: "text/css", mjs: "text/javascript", js: "text/javascript" };
    res.setHeader("Content-Type", type[file.split(".").pop()] || "text/plain");
    fs.readFile(path.join(root, file), (err, body) => res.writeHead(err ? 404 : 200).end(body));
  });
  const requests = [], errors = [];
  let archive;
  const host = await serve((req, res) => {
    requests.push({ headers: req.headers, url: req.url });
    if (req.url !== "/blocked") res.setHeader("Access-Control-Allow-Origin", app.url.slice(0, -1));
    if (req.url === "/pending") return;
    if (req.url === "/login") return res.writeHead(200, { "Content-Type": "text/html" }).end("Sign in");
    res.end(archive);
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 980 } });
  page.on("pageerror", err => errors.push(err.message));
  page.setDefaultTimeout(12000);
  const title = page.locator("#sessionTitle");
  const sessions = page.locator(".session-item");
  const click = id => page.click("#" + id);
  const ready = () => page.waitForSelector("#saveButton:enabled");
  async function download(id) {
    const [download] = await Promise.all([page.waitForEvent("download"), click(id)]);
    return fs.readFileSync(await download.path());
  }
  async function picture(name) {
    if (process.env.PREVIEW_DIR) await page.screenshot({path: path.join(process.env.PREVIEW_DIR, name + ".png")});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  try {
    await page.goto(app.url + "#open");
    await page.waitForSelector("#datasets[open] #openDataset");
    assert.equal(page.url(), app.url);
    assert.equal(requests.length, 0);
    await click("datasetsDone");
    await page.waitForSelector("#pythonDot.ready", { timeout: 60000 });
    await click("demoButton");
    await ready();
    assert.ok(await page.isVisible("#livePedal"));
    assert.ok(await page.isHidden("#liveSoft"));
    await click("zoomIn");
    assert.equal(await page.textContent("#zoomLevel"), "2×");
    await page.focus("#zoomTrack");
    await page.keyboard.press("Home");
    await click("selectionAction");
    await page.waitForSelector("#zoomFit:enabled");
    assert.match(await page.textContent("#selectionLabel"), /0\.800 s – 2\.400 s/);
    await click("zoomFit");
    assert.equal(await page.textContent("#zoomTimes"), "0.704 – 2.496 s");
    await click("zoomReset");
    await click("selectionAction");
    await ready();
    await title.fill("Local only");
    await click("saveButton");
    await sessions.first().waitFor();
    const midi = await download("exportMidi");
    await click("datasetsButton");
    await picture("open");
    await page.setInputFiles("#performanceFiles", ["Take A.mid", "Take B.mid"].map(name =>
      ({ name, buffer: midi, mimeType: "audio/midi" })));
    await page.waitForSelector("#datasetBar");
    await ready();
    assert.equal(await title.inputValue(), "Take A.mid");
    await page.setInputFiles("#scoreFile", path.join(root, "demo.musicxml"));
    await page.waitForFunction(() => document.querySelector("#scoreStatus").textContent.startsWith("11 matched"));
    await page.locator("#velocityGain").fill("1.35");
    await ready();
    const json = await download("exportJson");
    assert.ok(!JSON.parse(json).scoreReference.score.source);
    await page.selectOption("#datasetTake", "1");
    await ready();
    assert.equal(await title.inputValue(), "Take B.mid");
    await page.selectOption("#datasetTake", "0");
    await ready();
    await click("datasetsButton");
    await click("exportMode");
    await page.waitForSelector("#datasetChoices label:nth-child(3)");
    assert.equal(await page.locator("#datasetChoices input:checked").count(), 2);
    await page.check("#datasetUseScore");
    await page.fill("#datasetTitle", "Étude");
    await page.fill("#datasetVersion", "2.1");
    await picture("export");
    archive = await download("exportDataset");
    assert.equal(archive.toString("ascii", 0, 2), "PK");
    await click("datasetsDone");
    await click("datasetClose");
    await click("datasetsButton");
    await page.setInputFiles("#datasetFile", { name: "test.klavier", buffer: archive, mimeType: "application/zip" });
    await page.waitForSelector("#datasetBar");
    await ready();
    assert.equal(await page.inputValue("#velocityGain"), "1.35");
    assert.match(await page.textContent("#datasetName"), /Étude · v2.1/);
    await page.waitForFunction(() => document.querySelector("#scoreStatus").textContent.startsWith("11 matched"));
    assert.equal(await sessions.count(), 1);
    await picture("loaded");
    const direct = host.url + "file.klavier?token=test%2B1&part=2";
    await click("datasetsButton");
    await page.fill("#datasetURL", direct);
    await page.click("#datasetRemote button");
    await page.waitForSelector("#datasetShare");
    await ready();
    await page.selectOption("#datasetTake", "1");
    await ready();
    await click("compareTab");
    await page.waitForSelector("#compareA:enabled");
    assert.equal(await page.locator("#compareA option").count(), 2);
    await click("takesMode");
    await page.waitForSelector("#takeList input");
    assert.equal(await page.locator("#takeList input:checked").count(), 2);
    await click("takeAnalyze");
    await page.click('#takeMetrics button[data-key="pedal"]');
    assert.equal(await page.locator("#takeChart .pedal-index").count(), 2);
    await page.focus("#takeChart");
    for (let n = 0; n < 4; n++) await page.keyboard.press("ArrowRight");
    assert.deepEqual(await page.locator("#takeRows tr td:last-child").allTextContents(), ["127", "127"]);
    assert.match((await download("takeExport")).toString(), /sustain_cc64,soft_cc67,sostenuto_cc66/);
    await click("datasetShare");
    const link = await page.inputValue("#researchLink");
    assert.equal(new URLSearchParams(new URL(link).hash.slice(1)).get("dataset"), direct);
    assert.ok(link.endsWith("&take=2&view=compare"));
    await page.goto(app.url + "?fresh=1" + new URL(link).hash);
    await page.waitForSelector("#compareA:enabled", { timeout: 60000 });
    assert.equal(await title.inputValue(), "Take B.mid");
    assert.equal(await sessions.count(), 1);
    assert.equal(requests.length, 2);
    for (const { url, headers } of requests) {
      assert.equal(url, "/file.klavier?token=test%2B1&part=2");
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.referer, undefined);
    }
    await click("timelineTab");
    await ready();
    await page.waitForFunction(() => document.querySelector("#scoreStatus").textContent.startsWith("11 matched"));
    await click("saveButton");
    await page.waitForSelector(".session-item:nth-child(2)");
    assert.match(await sessions.last().textContent(), /Local only/);
    await page.setViewportSize({width: 390, height: 844});
    await picture("narrow");
    await click("datasetsButton");
    await picture("narrow-open");
    for (const [file, problem] of [["login", /web page/], ["blocked", /CORS/]]) {
      await page.fill("#datasetURL", host.url + file);
      await page.click("#datasetRemote button");
      await page.waitForSelector('#datasetMessage[role="alert"]');
      assert.match(await page.textContent("#datasetMessage"), problem);
      assert.equal(await title.inputValue(), "Take B.mid");
    }
    await page.setInputFiles("#datasetFile", { name: "broken.klavier", buffer: Buffer.from("oops"), mimeType: "application/zip" });
    await page.waitForFunction(() => document.getElementById("datasetMessage").textContent.includes("damaged"));
    assert.equal(await title.inputValue(), "Take B.mid");
    const pending = page.waitForRequest(host.url + "pending");
    await page.fill("#datasetURL", host.url + "pending");
    await page.click("#datasetRemote button");
    await pending;
    const cancelled = page.waitForEvent("requestfailed", r => r.url() === host.url + "pending");
    await click("datasetsDone");
    await cancelled;
    assert.equal(await title.inputValue(), "Take B.mid");
    await click("datasetClose");
    assert.equal(await sessions.count(), 2);
    await page.evaluate(json => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([json], "take.json", { type: "application/json" }));
      document.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
    }, json.toString());
    await page.waitForSelector("#datasetBar");
    await ready();
    assert.equal(await title.inputValue(), "Take A.mid");
    assert.equal(await page.inputValue("#velocityGain"), "1.35");
    assert.equal(await sessions.count(), 2);
    await page.evaluate(() => Object.defineProperty(window, "indexedDB", {
      get() { throw Error("Storage unavailable"); },
    }));
    await click("saveButton");
    await page.waitForFunction(() => document.getElementById("midiStatus").textContent.includes("Local save failed"));
    await click("datasetsButton");
    await click("exportMode");
    await page.waitForSelector('#datasetMessage[role="alert"]');
    assert.equal(await page.isEnabled("#exportDataset"), true);
    assert.deepEqual(errors, []);
    console.log("Dataset import, export, storage isolation, comparison, links and failure handling passed.");
  } catch (error) {
    console.error(await page.textContent("#datasetMessage"), await page.textContent("#pythonStatus"), errors);
    throw error;
  } finally {
    await browser.close();
    app.close();
    host.close();
  }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
