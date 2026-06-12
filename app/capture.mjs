// Screenshot tour of the app as crew member "erin".
import { chromium } from "playwright";
import { readFileSync, mkdirSync } from "node:fs";

const mnemonic = readFileSync("/tmp/erin-mnemonic.txt", "utf8").trim();
mkdirSync("../assets/screenshots", { recursive: true });
const out = (n) => `../assets/screenshots/${n}.png`;

const browser = await chromium.launch({
	args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
});
const ctx = await browser.newContext({
	viewport: { width: 1440, height: 900 },
	deviceScaleFactor: 2,
});
await ctx.addInitScript((m) => localStorage.setItem("arena/mnemonic/v1", m), mnemonic);
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("pageerror:", String(e).slice(0, 120)));

await page.goto("http://localhost:4173/");
await page.waitForSelector(".tabs", { timeout: 30000 });
console.log("member UI up");

// den — #general with chat replay + members
await page.waitForSelector(".chat-msg", { timeout: 15000 }).catch(() => console.log("no chat msgs!"));
await page.waitForTimeout(2500);
await page.screenshot({ path: out("den-general") });
console.log("✓ den-general");

// watch party: click ▶ channel, join voice (fake mic), bet panel visible
const watch = page.locator(".den-chan", { hasText: "▶" }).first();
if (await watch.count()) {
	await watch.click();
	await page.waitForSelector(".market-inline", { timeout: 8000 }).catch(() => {});
	await page.locator("button", { hasText: "join voice" }).first().click().catch(() => {});
	await page.waitForSelector(".tile", { timeout: 8000 }).catch(() => console.log("no tile"));
	await page.waitForTimeout(2000);
	await page.screenshot({ path: out("den-watch-party") });
	console.log("✓ den-watch-party");
}

const shoot = async (tab, name, waitFor) => {
	await page.locator(".tabs button", { hasText: tab }).first().click();
	if (waitFor) await page.waitForSelector(waitFor, { timeout: 8000 }).catch(() => {});
	await page.waitForTimeout(1200);
	await page.screenshot({ path: out(name), fullPage: name === "ledger" });
	console.log("✓ " + name);
};

await shoot("book", "book", ".outcome");
await shoot("wall", "wall", ".pinned-card");
await shoot("duels", "duels", ".card");
await shoot("ledger", "ledger", ".record-row");

await browser.close();
console.log("done");
process.exit(0);
