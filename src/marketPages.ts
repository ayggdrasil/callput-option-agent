import { CONFIG, resolveNetwork, withNetwork, type Network } from "./config.js";
import { getMarketSnapshot } from "./core.js";
import { isAllowedHttpHost, rateLimitRequest } from "./httpSecurity.js";

type Snapshot = Awaited<ReturnType<typeof getMarketSnapshot>>;
type Row = Snapshot["options"][number];

const SITE = "https://mcp.callput.app";
const STRIKES_EACH_SIDE = 5;
const MAX_EXPIRIES = 4;
export const PAGE_NETWORKS = ["base", "robinhood"] as const satisfies readonly Network[];
const APP_CHAIN: Record<(typeof PAGE_NETWORKS)[number], string> = { base: "base", robinhood: "robinhoodchain" };

const NAMES: Record<string, string> = {
  BTC: "Bitcoin", ETH: "Ether", TSLA: "Tesla", NVDA: "NVIDIA", COIN: "Coinbase", MU: "Micron", META: "Meta",
  GOOGL: "Alphabet", AAPL: "Apple", CRCL: "Circle", AMZN: "Amazon", MSFT: "Microsoft", PLTR: "Palantir",
  HOOD: "Robinhood Markets", SNDK: "Sandisk", SPCX: "SpaceX", QQQ: "Nasdaq-100 ETF", SPY: "S&P 500 ETF", EWY: "South Korea ETF"
};

export function pageUrl(network: string, symbol?: string): string {
  return `${SITE}/${network}/${symbol ? symbol.toLowerCase() : "markets"}.md`;
}

function label(symbol: string): string {
  return NAMES[symbol] ? `${NAMES[symbol]} (${symbol})` : symbol;
}

function usd(value: number): string {
  const digits = value > 0 && value < 0.01 ? 4 : 2;
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function utc(sec: number): string {
  return `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function live(snapshot: Snapshot, symbol: string, nowSec: number): Row[] {
  return snapshot.options.filter((row) => row.underlying === symbol && row.isAvailable && row.expirySec > nowSec);
}

function frontMatter(title: string, url: string, now: Date): string[] {
  return ["---", `title: ${title}`, `generated_at: ${now.toISOString()}`, `source_url: ${url}`, 'schema_version: "1"', "---", ""];
}

function notes(network: string): string[] {
  return [
    "## Before you quote these numbers",
    "",
    "- Prices are indicative, in US dollars per one unit of the underlying, before fees. The app shows the price you can trade at. Fetch this page again before each use.",
    "- CallPut stock and ETF options are synthetic onchain options. They are not broker-listed options, shares, ETFs or tokenized stocks, and give no dividends or voting rights.",
    "- A buyer can lose the whole premium. A seller can lose the collateral posted.",
    "- Stock and ETF quotes include a surcharge outside regular US market hours.",
    "- A listed symbol does not mean that you may trade it where you live. This page is information, not advice.",
    "",
    "## Links",
    "",
    `- [All markets on this network](${pageUrl(network)})`,
    `- [Trade in the CallPut app](https://app.callput.app/options?chain=${APP_CHAIN[network as keyof typeof APP_CHAIN]})`,
    "- [What CallPut is](https://callput.app/)",
    "- [Risk guide](https://app.callput.app/risk)",
    `- [CallPut MCP for agents](${SITE}/)`,
    ""
  ];
}

export function renderMarketsPage(snapshot: Snapshot, now: Date): string {
  const nowSec = Math.floor(now.getTime() / 1000);
  const network = CONFIG.NETWORK;
  const title = `CallPut option markets on ${CONFIG.NETWORK_NAME}`;
  const rows = Object.entries(CONFIG.UNDERLYINGS).map(([symbol, asset]) => {
    const options = live(snapshot, symbol, nowSec);
    const next = options.length ? utc(Math.min(...options.map((row) => row.expirySec))) : "none quoted";
    const spot = snapshot.spot[symbol];
    return `| [${label(symbol)}](${pageUrl(network, symbol)}) | ${asset.marketType === "CRYPTO" ? "Crypto" : "Stock or ETF"} | ${spot > 0 ? usd(spot) : "none"} | ${options.length} | ${next} |`;
  });
  return [
    ...frontMatter(title, pageUrl(network), now),
    `# ${title}`,
    "",
    `Onchain call and put options on US stocks, ETFs, Bitcoin and Ether, quoted on CallPut at ${utc(nowSec)}. Collateral is ${network === "robinhood" ? "USDG" : "USDC"}.`,
    "",
    "| Market | Type | Reference price (USD) | Options quoted now | Next expiry |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    ...notes(network)
  ].join("\n");
}

export function renderSymbolPage(snapshot: Snapshot, symbol: string, now: Date): string {
  const nowSec = Math.floor(now.getTime() / 1000);
  const network = CONFIG.NETWORK;
  const options = live(snapshot, symbol, nowSec);
  const spot = snapshot.spot[symbol];
  const title = `${label(symbol)} options on ${CONFIG.NETWORK_NAME}`;
  const lines = [
    ...frontMatter(title, pageUrl(network, symbol), now),
    `# ${title}`,
    "",
    options.length
      ? `CallPut quotes ${options.length} ${symbol} options on ${CONFIG.NETWORK_NAME} at ${utc(nowSec)}. The reference price is $${usd(spot)}.`
      : `CallPut quotes no ${symbol} options on ${CONFIG.NETWORK_NAME} at ${utc(nowSec)}.`,
    ""
  ];
  const expiries = [...new Set(options.map((row) => row.expirySec))].sort((a, b) => a - b);
  for (const expiry of expiries.slice(0, MAX_EXPIRIES)) {
    const rows = options.filter((row) => row.expirySec === expiry);
    const strikes = [...new Set(rows.map((row) => row.strikePrice))].sort((a, b) => a - b);
    const near = [
      ...strikes.filter((strike) => strike <= spot).slice(-STRIKES_EACH_SIDE),
      ...strikes.filter((strike) => strike > spot).slice(0, STRIKES_EACH_SIDE)
    ];
    const side = (strike: number, type: Row["optionType"]) => {
      const row = rows.find((candidate) => candidate.strikePrice === strike && candidate.optionType === type);
      return row ? `${usd(row.bid)} / ${usd(row.ask)}` : "none";
    };
    lines.push(
      `## Expires ${utc(expiry)}`,
      "",
      "| Strike | Call bid / ask | Put bid / ask |",
      "| --- | --- | --- |",
      ...near.map((strike) => `| ${strike.toLocaleString("en-US")} | ${side(strike, "Call")} | ${side(strike, "Put")} |`),
      ""
    );
  }
  if (expiries.length > MAX_EXPIRIES) lines.push(`${expiries.length - MAX_EXPIRIES} later expiries are in the app.`, "");
  return [...lines, ...notes(network)].join("\n");
}

function reply(status: number, body: string, extra: HeadersInit = {}): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/markdown; charset=utf-8", "Access-Control-Allow-Origin": "*", ...extra }
  });
}

export async function handleMarketPageRequest(
  request: Request,
  load: () => Promise<Snapshot> = getMarketSnapshot,
  now: () => Date = () => new Date()
): Promise<Response> {
  if (!isAllowedHttpHost(request)) return reply(421, "Host is not allowed\n");
  if (request.method !== "GET" && request.method !== "HEAD") return reply(405, "Use GET\n", { Allow: "GET, HEAD" });
  const rateLimit = rateLimitRequest(request, "market-pages");
  if (!rateLimit.allowed) return reply(429, "Too many requests\n", { "Retry-After": String(rateLimit.retryAfterSeconds) });

  const query = new URL(request.url).searchParams;
  let network: Network;
  try { network = resolveNetwork(query.get("network")); } catch { return reply(404, "Page not found\n"); }
  if (!(PAGE_NETWORKS as readonly string[]).includes(network)) return reply(404, "Page not found\n");
  return withNetwork(network, async () => {
    const page = (query.get("page") ?? "markets").toUpperCase();
    if (page !== "MARKETS" && !Object.hasOwn(CONFIG.UNDERLYINGS, page)) return reply(404, "Page not found\n");
    try {
      const snapshot = await load();
      const body = page === "MARKETS" ? renderMarketsPage(snapshot, now()) : renderSymbolPage(snapshot, page, now());
      return reply(200, body, { "Cache-Control": "public, max-age=60, s-maxage=60" });
    } catch {
      return reply(503, "Fresh market data is not available right now. Try again in a minute.\n", {
        "Cache-Control": "no-store", "Retry-After": "60"
      });
    }
  });
}
