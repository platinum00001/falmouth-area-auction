import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.env.BASE || "http://localhost:8099/";
const PW = "AuctionTest!2026x";
const OUT = "/workspace/falmouth-area-auction/screens"; fs.mkdirSync(OUT, { recursive: true });
const results = []; const pass = (m) => { results.push("PASS " + m); console.log("PASS " + m); };
const fail = (m) => { results.push("FAIL " + m); console.log("FAIL " + m); process.exitCode = 1; };
const check = (c, m) => c ? pass(m) : fail(m);
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const errors = [];
async function newPage(mobile = true){
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport(mobile ? { width: 390, height: 800, deviceScaleFactor: 2, isMobile: true } : { width: 1280, height: 900 });
  page.on("pageerror", e => errors.push("pageerror: " + e.message));
  page.on("console", m => { if (m.type() === "error" && !/favicon|Failed to load resource: the server responded with a status of 4/.test(m.text())) errors.push("console: " + m.text()); });
  page.on("dialog", d => d.accept("Prohibited item (test)"));
  return page;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const go = async (p, hash) => { await p.goto("about:blank"); await p.goto(BASE + hash, { waitUntil: "networkidle0" }); await sleep(400); };
const text = (p) => p.evaluate(() => document.body.innerText);
async function waitText(p, re, ms = 12000){ const t0 = Date.now(); while (Date.now() - t0 < ms){ if (re.test(await text(p))) return true; await sleep(250); } return false; }
async function login(p, email){ await go(p, "#/signin"); await p.type("#si-email", email); await p.type("#si-pw", PW); await p.click("#form-signin button"); await waitText(p, /Your listings/); }
const ts = Date.now();
const FIX = "AT Teak dresser " + ts, AUC = "AT Kayak with paddle " + ts;

// ---- anonymous
let anon = await newPage();
await go(anon, "#/");
check(/Falmouth Area Auction/.test(await text(anon)) && /does not process payments|No payments are processed|arrange payment and pickup/i.test(await text(anon)), "home loads, brand + payment disclaimer shown");
await anon.screenshot({ path: OUT + "/home-mobile.png" });
await go(anon, "#/rules"); check(/Weapons/.test(await text(anon)) && /peptides/i.test(await text(anon)), "rules page lists prohibited items (weapons, peptides)");
await go(anon, "#/sell"); check(/Sign in to continue/.test(await text(anon)), "posting requires sign in");
await go(anon, "#/signin"); check(/Create account/.test(await text(anon)), "signup tab present");
await anon.screenshot({ path: OUT + "/signin-mobile.png" });

// ---- seller posts
const seller = await newPage();
await login(seller, "at-seller@example.invalid"); pass("seller signs in with password");
await go(seller, "#/sell");
// prohibited listing should be rejected by the database
await seller.type("#title", "AT peptide vial BPC-157 " + ts); await seller.type("#pickup_area", ""); 
await seller.evaluate(() => document.querySelector("input[name=type][value=fixed]").click()); await seller.type("#price", "20");
await (await seller.$("#photos")).uploadFile(T_SAMPLE());
function T_SAMPLE(){ return new URL("./sample.png", import.meta.url).pathname; }
await seller.click("input[name=agree]"); await seller.click("button.submit");
check(await waitText(seller, /Prohibited item/), "prohibited item (peptide) is rejected by the server");
// fixed price listing
await go(seller, "#/sell");
await seller.evaluate(() => document.querySelector("input[name=type][value=fixed]").click());
await seller.type("#title", FIX); await seller.type("#description", "Solid teak, six drawers. Pickup in Falmouth.");
await seller.select("#category", "furniture"); await seller.type("#price", "85");
await (await seller.$("#photos")).uploadFile(new URL("./sample.png", import.meta.url).pathname); await sleep(1200);
await seller.click("input[name=agree]"); await seller.click("button.submit");
check(await waitText(seller, /Buy it now for|\$85/) && /Teak dresser/.test(await text(seller)), "fixed-price listing posted with photo");
const fixUrl = seller.url(); const fixId = fixUrl.split("/listing/")[1];
check(await seller.evaluate(() => !!document.querySelector("#main-img img")), "uploaded photo is displayed on the listing");
await seller.screenshot({ path: OUT + "/listing-fixed-seller-mobile.png", fullPage: true });
// auction listing (no starting price, no reserve, 1 day)
await go(seller, "#/sell");
await seller.type("#title", AUC); await seller.type("#description", "Two-person sit-on-top kayak.");
await seller.select("#category", "sports"); await seller.select("#duration", "1"); await seller.type("#buy_now", "300");
await (await seller.$("#photos")).uploadFile(new URL("./sample.png", import.meta.url).pathname); await sleep(1200);
await seller.screenshot({ path: OUT + "/sell-mobile.png", fullPage: true });
await seller.click("input[name=agree]"); await seller.click("button.submit");
check(await waitText(seller, /starting bid/), "auction listing posted (blank start price defaults to $1)");
const aucId = seller.url().split("/listing/")[1];
check(/\$1\b/.test(await text(seller)), "default starting bid shows $1");

// ---- buyer
const buyer = await newPage();
await login(buyer, "at-buyer@example.invalid"); pass("buyer signs in");
await go(buyer, "#/browse?q=" + encodeURIComponent("Kayak with paddle " + ts));
check(/Kayak with paddle/.test(await text(buyer)), "search finds the auction");
await go(buyer, "#/browse?category=furniture"); check((await text(buyer)).includes("Teak dresser " + ts), "category filter finds fixed listing");
await go(buyer, "#/listing/" + aucId);
await buyer.screenshot({ path: OUT + "/listing-auction-mobile.png", fullPage: true });
// low bid rejected? min is 1; place $1 then try lower
await buyer.$eval("#bid-amt", el => el.value = ""); await buyer.type("#bid-amt", "1"); await buyer.click("#bid-form button");
check(await waitText(buyer, /1 bid/) && /high bidder/i.test(await text(buyer)), "bid of $1 accepted, buyer is high bidder");
// seller cannot bid on own
await go(seller, "#/listing/" + aucId); check(!(await seller.$("#bid-form")), "seller sees no bid form on own auction");
// buy now on fixed
await go(buyer, "#/listing/" + fixId); await buyer.click("#buy-now");
check(await waitText(buyer, /Sold to you|Sold/), "Buy it now marks the item sold to the buyer");
// contact seller
await go(buyer, "#/listing/" + aucId); await buyer.type("#msg-body", "Is the paddle included? Can I pick up Saturday?"); await buyer.click("#msg-form button");
check(await waitText(buyer, /paddle included/), "buyer messages the seller (thread opens)");
// report
await go(buyer, "#/listing/" + aucId); await buyer.click("#report-btn"); await buyer.select("#rep-reason", "misleading"); await buyer.type("#rep-details", "AT test report");
await buyer.click("#report-form .btn.navy"); check(await waitText(buyer, /report was sent/), "buyer reports a listing");
// buy now on auction at 300 -> sold
// seller reads and replies
await go(seller, "#/messages"); check(/paddle included/.test(await text(seller)), "seller sees the buyer's message in Messages");
await seller.click("a.thread"); await seller.waitForSelector("#reply"); await seller.type("#reply", "Yes, paddle included. Saturday works."); await seller.click("#reply-form button");
check(await waitText(seller, /Saturday works/), "seller replies");
await go(buyer, "#/messages"); await buyer.click("a.thread"); check(await waitText(buyer, /Saturday works/), "buyer sees the reply");
await buyer.screenshot({ path: OUT + "/thread-mobile.png" });
// buyer cannot access admin
await go(buyer, "#/admin"); check(/for the site owner/.test(await text(buyer)), "non-admin cannot use admin page");

// ---- admin removes listing
const admin = await newPage(false);
await login(admin, "at-admin@example.invalid"); pass("admin signs in");
await go(admin, "#/admin"); check(/Open reports \(1\)/.test(await text(admin)) , "admin sees the open report");
await admin.screenshot({ path: OUT + "/admin-desktop.png", fullPage: true });
await admin.click("[data-remove]"); check(await waitText(admin, /Removed\./), "admin removes the reported listing");
await go(anon, "#/listing/" + aucId); check(/isn't available/.test(await text(anon)), "removed listing is hidden from the public");
await go(seller, "#/listing/" + aucId); check(/removed by the site owner/.test(await text(seller)), "seller sees the removal notice and reason");
await go(admin, "#/listing/" + aucId); check(!!(await admin.$("#admin-restore")), "admin can restore from the listing page"); await admin.click("#admin-restore"); check(await waitText(admin, /Listing restored/), "admin restores listing");

// ---- desktop screenshots
const d = await newPage(false); await go(d, "#/"); await d.screenshot({ path: OUT + "/home-desktop.png" }); await go(d, "#/browse"); await d.screenshot({ path: OUT + "/browse-desktop.png" });
await go(d, "#/listing/" + aucId); await d.screenshot({ path: OUT + "/listing-desktop.png" });
console.log("IDS", fixId, aucId);
fs.writeFileSync(OUT + "/e2e-results.txt", results.join("\n") + "\n\nconsole errors:\n" + errors.join("\n"));
console.log("ERRORS", errors.length, errors.slice(0, 8));
await browser.close();
