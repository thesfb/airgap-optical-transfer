import puppeteer from "/home/baldbee/.npm/_npx/0f94ee7615faf582/node_modules/puppeteer-core/lib/puppeteer/puppeteer-core.js";

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/chromium",
  headless: "new",
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--ignore-certificate-errors"],
});
const results = { errors: [], title: null };
try {
  const page = await browser.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().includes("404")) results.errors.push(msg.text());
  });
  page.on("pageerror", (err) => results.errors.push(`pageerror: ${err.message}`));
  await page.goto("https://localhost:4173/receive/", { waitUntil: "networkidle0" });
  await page.waitForSelector("#start");
  results.title = await page.title();
  const hasStart = await page.$eval("#start", (el) => el.textContent);
  results.startButton = hasStart;
} finally {
  await browser.close();
}
console.log("RECEIVER:", JSON.stringify(results));
process.exit(results.errors.length === 0 && results.startButton ? 0 : 1);
