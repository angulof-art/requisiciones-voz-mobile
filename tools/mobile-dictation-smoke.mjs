import assert from "node:assert/strict";
import { chromium, devices } from "playwright-core";

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
  args: ["--no-sandbox"]
});
const base = "http://127.0.0.1:4177/";
try {
  const context = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  await context.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await context.addInitScript(() => {
    window.SpeechRecognition = undefined;
    window.webkitSpeechRecognition = class {
      constructor() { window.fakeSpeech = this; this.starts = 0; this.aborts = 0; }
      start() { this.starts++; if (!this.suppressStart) this.onstart(); }
      stop() { if (!this.suppressEnd) this.onend(); }
      abort() { this.aborts++; this.onend(); }
      finish(text) {
        const result = [{ transcript: text }];
        result.isFinal = true;
        this.onresult({ resultIndex: 0, results: [result] });
        this.onend();
      }
    };
  });
  const page = await context.newPage();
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
  await page.evaluate(() => { fakeSpeech.onerror({ error: "not-allowed" }); fakeSpeech.onend(); });
  assert.match(await page.locator("#speechStatus").textContent(), /micrófono del teclado/);
  await page.evaluate(() => { fakeSpeech.suppressStart = true; });
  await page.locator("#voiceButton").tap();
  await page.locator("#voiceButton").tap();
  assert.equal(await page.evaluate(() => fakeSpeech.aborts), 1);
  assert.match(await page.locator("#speechStatus").textContent(), /cancelado/);

  await page.evaluate(() => { fakeSpeech.suppressStart = false; });
  await page.locator("#voiceButton").tap();
  await page.evaluate(() => fakeSpeech.onend());
  assert.match(await page.locator("#speechStatus").textContent(), /Safari no devolvió texto/);
  await page.locator("#keyboardDictationButton").tap();
  assert.equal(await page.locator("#transcriptInput").evaluate(input => input === document.activeElement), true);
  await page.locator("#transcriptInput").fill("2 kilos de tomate");
  await page.locator("#processTranscriptButton").tap();
  assert.equal(await page.locator("#itemsList .item-card").count(), 2);

  await page.locator("#voiceButton").tap();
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

  await page.evaluate(() => { fakeSpeech.suppressEnd = true; });
  await page.locator("#voiceButton").tap();
  await page.locator("#voiceButton").tap();
  await page.getByText("Safari no devolvió texto. Pruebe Dictar con el teclado.", { exact: true }).waitFor({ timeout: 5500 });
  assert.equal(await page.locator("#voiceButton").getAttribute("aria-pressed"), "false");

  const unsupported = await browser.newContext({ ...devices["iPhone 13"], serviceWorkers: "block" });
  await unsupported.addInitScript(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
  const fallback = await unsupported.newPage();
  await fallback.goto(base);
  await fallback.locator("#voiceButton").waitFor({ state: "visible" });
  assert.equal(await fallback.locator("#voiceButton").isEnabled(), false);
  assert.match(await fallback.locator("#speechStatus").textContent(), /micrófono del teclado/);
  assert.equal(await fallback.locator("#transcriptInput").isEnabled(), true);
  console.log("Dictado móvil: resultado final, permiso denegado, cancelación, resultado parcial, sin respuesta y teclado verificados.");
} finally {
  await browser.close();
}
