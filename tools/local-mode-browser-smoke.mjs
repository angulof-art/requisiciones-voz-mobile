import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium",
  headless: true, args: ["--no-sandbox"] });
try {
  const base = process.env.QA_URL || "http://127.0.0.1:4177/";
  const context = await browser.newContext({ viewport: {width:390,height:844}, isMobile:true, hasTouch:true,
    serviceWorkers:"block" });
  await context.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  const page = await context.newPage();
  page.on("pageerror", error => console.error(error));
  const wait = sel => page.locator(sel).waitFor({state:"visible",timeout:8000});
  const add = async input => {await page.locator("#transcriptInput").fill(input); await page.locator("#processTranscriptButton").click();};
  await page.goto(base);
  await wait("#transcriptInput");
  assert(await page.locator("#authGate").isHidden());
  await page.locator("#requestedBy").fill("PRUEBA LOCAL");
  await add("5 kilos de azúcar, 10 kilos de papa blanca");
  assert.equal(await page.locator("#itemsList .item-card").count(), 2);
  assert((await page.locator(".item-family-heading").count()) > 0);
  await add("Agregue 10 kilos más de azúcar");
  const sugar = page.locator(".item-card").filter({has:page.locator('[data-field=productName][value*="Azúcar" i]')});
  assert.equal(await sugar.locator('[data-field=quantity]').inputValue(),"15");
  await add("Agregue 2 cajas más de azúcar");
  assert.equal(await sugar.locator('[data-field=quantity]').inputValue(),"15");
  await page.locator("#itemGrouping").selectOption("flat");
  assert.equal(await page.locator(".item-family-heading").count(),0);
  await page.waitForTimeout(700);
  await page.reload();
  await wait("#transcriptInput");
  assert.equal(await sugar.locator('[data-field=quantity]').inputValue(),"15");
  await page.locator("#connectAccountButton").click();
  await wait("#authGate");
  await page.locator("#loginCancelButton").click();
  await wait("#transcriptInput");
  assert.equal(await sugar.locator('[data-field=quantity]').inputValue(),"15");
  console.log("Mobile local-mode browser smoke OK");
} finally {
  await browser.close();
}
