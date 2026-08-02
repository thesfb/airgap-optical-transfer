import puppeteer from "/home/baldbee/.npm/_npx/0f94ee7615faf582/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js";
import { writeFileSync } from "node:fs";

const results = { consoleErrors: [], sendOk: false, gridLabel: null, payloadText: null, framesSeen: 0 };

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/chromium",
  headless: "new",
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--autoplay-policy=no-user-gesture-required", "--ignore-certificate-errors"],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      // The page has no favicon link, so Chromium requests /favicon.ico by
      // default and the preview server 404s it — a browser default, not an
      // application error.
      if (msg.text().includes("404")) return;
      errors.push(msg.text());
    }
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));

  await page.goto("https://localhost:4173/send/", { waitUntil: "networkidle0" });
  await page.waitForSelector("#mode");

  // 1. Mode select offers the Color grid option
  const modeOptions = await page.$$eval("#mode option", (opts) => opts.map((o) => o.textContent));
  results.gridLabel = modeOptions.includes("Color grid") ? "present" : "MISSING";
  console.log("mode options:", modeOptions.join(", "));

  // 2. Switch to Color grid and check the payload label updates
  await page.select("#mode", "grid");
  await page.waitForFunction(() => {
    const el = document.querySelector("#payload");
    return el && el.textContent.includes("B");
  });
  results.payloadText = await page.$eval("#payload", (el) => el.textContent);
  console.log("payload label (grid):", results.payloadText);

  // 3. Feed a file and start the stream
  const testFile = "/tmp/grid-browser-test.bin";
  writeFileSync(testFile, Buffer.alloc(200_000, 7));
  const input = await page.$("#file");
  await input.uploadFile(testFile);
  await page.click("#start");
  await page.waitForFunction(() => {
    const frames = document.querySelector("#frames");
    return frames && Number(frames.textContent) >= 3;
  }, { timeout: 15000 });
  results.framesSeen = Number(await page.$eval("#frames", (el) => el.textContent));
  console.log("frames rendered:", results.framesSeen);
  const status = await page.$eval("#status", (el) => el.textContent);
  console.log("status:", status);
  results.sendOk = results.framesSeen >= 3;

  // Stop the stream
  await page.click("#stop");
  await new Promise((resolve) => setTimeout(resolve, 300));
  results.consoleErrors = errors.filter((e) => !e.includes("favicon") && !e.includes("autoplay"));
} finally {
  await browser.close();
}

console.log("RESULT:", JSON.stringify(results, null, 2));
process.exit(results.sendOk && results.gridLabel === "present" && results.consoleErrors.length === 0 ? 0 : 1);
