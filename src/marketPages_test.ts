import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { DEPLOYMENTS } from "./networkDeployments.js";
import { BASE_CONFIG } from "./baseConfig.js";
import { handleMarketPageRequest, PAGE_NETWORKS, pageUrl } from "./marketPages.js";

const now = new Date("2026-12-30T12:00:00.000Z");
const expiry = Date.parse("2027-01-02T08:00:00Z") / 1000;
const option = (strikePrice: number, optionType: "Call" | "Put", expirySec = expiry) => ({
  instrument: "", optionId: "1", strikePrice, markPrice: 5, bid: 4.9, ask: 5.1, riskPremiumRateForBuy: 0,
  riskPremiumRateForSell: 0, underlying: "TSLA", optionType, expirySec, expiryCode: "", isAvailable: true, iv: null
});
const snapshot = {
  spot: Object.fromEntries(Object.keys(BASE_CONFIG.UNDERLYINGS).map((symbol) => [symbol, symbol === "TSLA" ? 401.5 : 10])),
  options: [390, 395, 400, 405, 410].flatMap((strike) => [option(strike, "Call"), option(strike, "Put")])
    .concat(option(400, "Call", now.getTime() / 1000 - 60))
};
let visitor = 0;
const get = (path: string, load: any = async () => snapshot, method = "GET") =>
  handleMarketPageRequest(new Request(`https://mcp.callput.app/api/market-page${path}`, {
    method, headers: { "x-forwarded-for": `10.0.0.${visitor++}` }
  }), load, () => now);

test("the overview lists every configured market with a dated, linked row", async () => {
  for (const network of PAGE_NETWORKS) {
    const response = await get(`?network=${network}&page=markets`);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type")!, /^text\/markdown/);
    assert.match(body, /generated_at: 2026-12-30T12:00:00.000Z/);
    const symbols = Object.keys(network === "base" ? BASE_CONFIG.UNDERLYINGS : DEPLOYMENTS[network].underlyings);
    for (const symbol of symbols) assert.ok(body.includes(`](${pageUrl(network, symbol)})`), `${network} ${symbol}`);
    assert.match(body, network === "base" ? /Collateral is USDC\./ : /Collateral is USDG\./);
    assert.match(body, /Tesla \(TSLA\).*\| 401\.50 \| 10 \| 2027-01-02 08:00 UTC \|/);
  }
});

test("a symbol page shows unexpired strikes, prices and the limits of the product", async () => {
  const body = await (await get("?network=base&page=tsla")).text();
  assert.match(body, /# Tesla \(TSLA\) options on Base/);
  assert.match(body, /## Expires 2027-01-02 08:00 UTC/);
  assert.match(body, /\| 400 \| 4\.90 \/ 5\.10 \| 4\.90 \/ 5\.10 \|/);
  assert.equal(body.match(/## Expires/g)?.length, 1);
  assert.match(body, /not broker-listed options, shares, ETFs or tokenized stocks/);
});

test("a market with no quotes says so", async () => {
  assert.match(await (await get("?network=base&page=ewy")).text(), /CallPut quotes no EWY options on Base/);
});

test("unknown pages, the testnet and stale data never look like live markets", async () => {
  for (const path of ["?network=base&page=gme", "?network=giwa&page=markets", "?network=x", "?page=__proto__"]) {
    assert.equal((await get(path)).status, 404, path);
  }
  const stale = await get("?network=base", async () => { throw new Error("STALE_MARKET_DATA"); });
  assert.equal(stale.status, 503);
  assert.equal(stale.headers.get("cache-control"), "no-store");
  assert.equal((await get("", undefined, "POST")).status, 405);
});

test("the sitemap, llms.txt and routes carry the pages", () => {
  const sitemap = fs.readFileSync("sitemap.xml", "utf8");
  const llms = fs.readFileSync("llms.txt", "utf8");
  const routes = JSON.parse(fs.readFileSync("vercel.json", "utf8")).routes;
  const route = routes.find((entry: any) => entry.dest?.startsWith("/api/market-page.ts"));
  for (const network of PAGE_NETWORKS) {
    assert.ok(llms.includes(pageUrl(network)));
    const symbols = Object.keys(network === "base" ? BASE_CONFIG.UNDERLYINGS : DEPLOYMENTS[network].underlyings);
    for (const url of [pageUrl(network), ...symbols.map((symbol) => pageUrl(network, symbol))]) {
      assert.ok(sitemap.includes(`<loc>${url}</loc>`), url);
      assert.match(new URL(url).pathname, new RegExp(`^${route.src}$`));
    }
  }
});
