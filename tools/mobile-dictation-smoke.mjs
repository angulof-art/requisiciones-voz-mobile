import assert from "node:assert/strict";
import { chromium, devices, webkit } from "playwright-core";

const browser = process.env.QA_BROWSER === "webkit"
  ? await webkit.launch()
  : await chromium.launch({
    executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
    args: ["--no-sandbox"]
  });
const base = process.env.QA_URL || "http://127.0.0.1:4177/";
function installSpeechMock() {
    window.SpeechRecognition = undefined;
    window.speechOptions = {};
    window.speechSessions = [];
    window.webkitSpeechRecognition = class {
      constructor() {
        window.fakeSpeech = this;
        window.speechSessions.push(this);
        this.starts = 0;
        this.stops = 0;
        this.aborts = 0;
      }
      start() {
        if (++this.starts > 1) throw new DOMException("Already started", "InvalidStateError");
        if (!speechOptions.suppressStart) this.onstart();
      }
      stop() {
        this.stops++;
        if (!speechOptions.suppressEnd) this.onend();
      }
      abort() { this.aborts++; this.onend(); }
      finish(text) {
        const result = [{ transcript: text }];
        result.isFinal = true;
        this.onresult({ resultIndex: 0, results: [result] });
        this.onend();
      }
    };
}

try {
  const context = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  await context.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await context.addInitScript(installSpeechMock);
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(base);
  await page.locator("#voiceButton").tap();
  assert.deepEqual(await page.evaluate(() => ({
    lang: fakeSpeech.lang, continuous: fakeSpeech.continuous, starts: fakeSpeech.starts
  })), { lang: "es-MX", continuous: false, starts: 1 });
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "true");
  await page.evaluate(() => fakeSpeech.finish("5 kilos de azúcar"));
  await page.locator("#itemsList .item-card").waitFor();
  assert.equal(await page.locator("#itemsList .item-card").count(), 1);
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "false");
  assert.equal(await page.evaluate(() => fakeSpeech.starts), 1);
  await page.locator("#voiceButton").tap();
  await page.evaluate(() => { fakeSpeech.onerror({ error: "aborted" }); fakeSpeech.onend(); });
  assert.match(await page.locator("#speechStatus").textContent(), /Safari interrumpió/);
  assert.match(await page.locator("#voiceButton").textContent(), /Toque y hable/);
  await page.locator("#voiceButton").tap();
  await page.evaluate(() => { fakeSpeech.onerror({ error: "not-allowed" }); fakeSpeech.onend(); });
  assert.match(await page.locator("#speechStatus").textContent(), /micrófono del teclado/);
  await page.locator("#voiceButton").tap();
  assert.equal(await page.locator("#transcriptInput").evaluate(input => input === document.activeElement), true);
  assert.equal(await page.evaluate(() => speechSessions.length), 3);

  await page.evaluate(() => { speechOptions.suppressStart = true; });
  await page.getByRole("button", { name: "Probar micrófono de la app" }).tap();
  await page.clock.fastForward(11000);
  assert.match(await page.locator("#speechStatus").textContent(), /micrófono no inició/);
  assert.equal(await page.evaluate(() => fakeSpeech.aborts), 1);

  await page.getByRole("button", { name: "Probar micrófono de la app" }).tap();
  await page.locator("#voiceButton").tap();
  assert.equal(await page.evaluate(() => fakeSpeech.aborts), 1);
  assert.match(await page.locator("#speechStatus").textContent(), /cancelado/);

  await page.evaluate(() => { speechOptions.suppressStart = false; });
  await page.locator("#voiceButton").tap();
  await page.evaluate(() => speechSessions[1].finish("50 kilos de tomate"));
  assert.equal(await page.locator("#itemsList .item-card").count(), 1);
  await page.evaluate(() => fakeSpeech.onend());
  assert.match(await page.locator("#speechStatus").textContent(), /Safari no devolvió texto/);
  await page.locator("#voiceButton").tap();
  assert.equal(await page.locator("#transcriptInput").evaluate(input => input === document.activeElement), true);
  await page.locator("#transcriptInput").fill("2 kilos de tomate");
  await page.locator("#processTranscriptButton").tap();
  assert.equal(await page.locator("#itemsList .item-card").count(), 2);

  await page.getByRole("button", { name: "Probar micrófono de la app" }).tap();
  await page.evaluate(() => {
    const partial = [{ transcript: "3 kilos de cebolla" }];
    partial.isFinal = false;
    fakeSpeech.onresult({ resultIndex: 0, results: [partial] });
    fakeSpeech.onend();
  });
  assert.equal(await page.locator("#itemsList .item-card").count(), 2);
  assert.equal(await page.locator("#transcriptInput").inputValue(), "3 kilos de cebolla");
  await page.locator("#processTranscriptButton").tap();
  assert.equal(await page.locator("#itemsList .item-card").count(), 3);

  await page.evaluate(() => { speechOptions.suppressEnd = true; });
  await page.locator("#voiceButton").tap();
  await page.evaluate(() => {
    const confirmed = Object.assign([{ transcript: "2 kilos de zanahoria" }], { isFinal: true });
    const partial = Object.assign([{ transcript: "1 kilo de chile dulce" }], { isFinal: false });
    fakeSpeech.onresult({ resultIndex: 0, results: [confirmed, partial] });
  });
  const restarted = await page.locator("#voiceButton").evaluate((button) => {
    const before = speechSessions.length;
    const previous = fakeSpeech;
    button.click();
    button.click();
    previous.finish("50 kilos de tomate");
    return { before, after: speechSessions.length, previousAborts: previous.aborts };
  });
  assert.equal(restarted.after, restarted.before + 1);
  assert.equal(restarted.previousAborts, 1);
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#itemsList .item-card").count(), 4);
  assert.equal(await page.locator("#transcriptInput").inputValue(), "1 kilo de chile dulce");
  await page.evaluate(() => {
    const confirmed = Object.assign([{ transcript: "1 kilo de pepino" }], { isFinal: true });
    fakeSpeech.onresult({ resultIndex: 0, results: [confirmed] });
  });
  assert.equal(await page.locator("#itemsList .item-card").count(), 5);
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "false");
  await page.locator("#processTranscriptButton").tap();
  assert.equal(await page.locator("#itemsList .item-card").count(), 6);
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "false");

  await page.locator("#voiceButton").tap();
  const restartedWithoutText = await page.locator("#voiceButton").evaluate((button) => {
    const before = speechSessions.length;
    button.click();
    button.click();
    return speechSessions.length - before;
  });
  assert.equal(restartedWithoutText, 1);
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "true");
  await page.clock.fastForward(13000);
  await page.clock.fastForward(3000);
  assert.match(await page.locator("#speechStatus").textContent(), /Safari no devolvió texto/);
  assert.match(await page.locator("#voiceButton").textContent(), /Dictar con teclado/);

  const unsupported = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  await unsupported.addInitScript(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
  const fallback = await unsupported.newPage();
  await fallback.goto(base);
  await fallback.locator("#voiceButton").waitFor({ state: "visible" });
  await fallback.locator("#voiceButton").tap();
  assert.equal(await fallback.locator("#transcriptInput").evaluate(input => input === document.activeElement), true);
  assert.match(await fallback.locator("#speechStatus").textContent(), /micrófono del teclado/);

  const installed = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  await installed.addInitScript(installSpeechMock);
  await installed.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
  });
  const standalone = await installed.newPage();
  await standalone.goto(base);
  await standalone.locator("#voiceButton").tap();
  assert.equal(await standalone.evaluate(() => fakeSpeech.starts), 1);
  await standalone.locator("#voiceButton").tap();
  assert.equal(await standalone.evaluate(() => fakeSpeech.stops), 1);
  await standalone.locator("#voiceButton").tap();
  assert.equal(await standalone.locator("#transcriptInput").evaluate(input => input === document.activeElement), true);
  await standalone.locator("#transcriptInput").fill("2 kilos de tomate");
  await standalone.locator("#processTranscriptButton").tap();
  assert.equal(await standalone.locator("#itemsList .item-card").count(), 1);
  const repeatedKeyboard = await standalone.locator("#transcriptInput").evaluate((input) => {
    input.focus();
    let refocused = false;
    input.addEventListener("focus", () => { refocused = true; }, { once: true });
    document.querySelector("#voiceButton").click();
    return { refocused, focused: document.activeElement === input };
  });
  assert.deepEqual(repeatedKeyboard, { refocused: true, focused: true });

  for (const [platform, options] of [["PC", devices["Desktop Chrome"]], ["Android", devices["Pixel 7"]]]) {
    const deviceContext = await browser.newContext({ ...options, serviceWorkers: "block" });
    await deviceContext.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
    await deviceContext.addInitScript(installSpeechMock);
    const devicePage = await deviceContext.newPage();
    await devicePage.goto(base);
    const voice = devicePage.locator("#voiceButton");
    if (platform === "PC") {
      await voice.hover();
      await devicePage.mouse.down();
      assert.equal(await devicePage.evaluate(() => speechSessions.length), 0);
      await devicePage.mouse.up();
    } else {
      await voice.tap();
    }
    assert.equal(await voice.getAttribute("aria-pressed"), "true", platform);
    assert.equal(await devicePage.evaluate(() => fakeSpeech.stops), 0, platform);
    await voice.click();
    assert.equal(await devicePage.evaluate(() => fakeSpeech.stops), 1, platform);
    assert.equal(await voice.getAttribute("aria-pressed"), "false", platform);
    await voice.press("Space");
    assert.equal(await voice.getAttribute("aria-pressed"), "true", platform);
    await devicePage.evaluate(() => fakeSpeech.finish("2 kilos de tomate"));
    assert.equal(await devicePage.locator("#itemsList .item-card").count(), 1, platform);
    await devicePage.evaluate(() => { fakeSpeech.onerror({ error: "aborted" }); fakeSpeech.onend(); });
    assert.match(await devicePage.locator("#speechStatus").textContent(), /El dictado se detuvo/, platform);
    await voice.click();
    assert.equal(await voice.getAttribute("aria-pressed"), "true", platform);
    await deviceContext.close();
  }
  console.log("Dictado por toque en iPhone, Android y PC, con permisos, interrupciones y teclado verificados.");
} finally {
  await browser.close();
}
