// PROTOTYPE validator — expects the local server to be running on port 4179.
const { chromium } = require("playwright");

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error)));

  await page.goto("http://127.0.0.1:4179/?variant=A");
  await page.click('[data-mode="bus"]');
  await page.click('[data-line-toggle="58"]');
  await page.click('.stop[data-line="58"]');
  const inspected = await page.locator(".feature-popover").innerText();

  await page.click('[data-action="pan"]');
  await page.waitForTimeout(900);
  const feedback = await page.locator(".map-feedback").innerText();

  await page.keyboard.press("ArrowRight");
  const variantB = await page.locator(".switcher-label").innerText();
  await page.screenshot({ path: "/tmp/transitstay-prototype-b.png" });

  await page.keyboard.press("ArrowRight");
  const variantC = await page.locator(".switcher-label").innerText();
  await page.screenshot({ path: "/tmp/transitstay-prototype-c.png" });

  console.log(JSON.stringify({ inspected, feedback, variantB, variantC, pageErrors }, null, 2));
  await browser.close();
})();
