const API = "https://api.coinpaprika.com/v1";

const FRESH = { global: 180, markets: 180, history: 3600 };
const STALE = { global: 21600, markets: 21600, history: 172800 };

const PUBLIC_CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...PUBLIC_CORS,
      ...headers
    }
  });
}

function cacheKey(request, path) {
  const u = new URL(request.url);
  u.pathname = "/__nova_cache" + path;
  u.search = "";
  return new Request(u.toString(), { method: "GET" });
}

async function readCache(request, path, kind) {
  const cache = caches.default;
  const key = cacheKey(request, path);
  const cached = await cache.match(key);
  const stored = cached ? Number(cached.headers.get("x-nova-stored-at") || 0) : 0;
  const age = cached && stored > 0
    ? Math.max(0, Math.floor((Date.now() - stored) / 1000))
    : Infinity;

  if (cached && age <= FRESH[kind]) {
    const headers = new Headers(cached.headers);
    for (const [name, value] of Object.entries(PUBLIC_CORS)) headers.set(name, value);
    headers.set("x-nova-cache", "HIT");
    headers.set("x-nova-age", String(age));
    return {
      response: new Response(cached.body, { status: 200, headers }),
      cached,
      age,
      key
    };
  }
  return { response: null, cached, age, key };
}

async function saveCache(key, data, kind) {
  await caches.default.put(key, new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${STALE[kind]}`,
      "x-nova-stored-at": String(Date.now())
    }
  }));
}

function staleResponse(cached, age, upstreamError) {
  const headers = new Headers(cached.headers);
  for (const [name, value] of Object.entries(PUBLIC_CORS)) headers.set(name, value);
  headers.set("x-nova-cache", "STALE");
  headers.set("x-nova-age", String(age));
  // Do not expose upstream error text in public response headers.
  headers.delete("x-nova-upstream-error");
  return new Response(cached.body, { status: 200, headers });
}

async function getCoinPaprika(request, path, url, kind, transform) {
  const state = await readCache(request, path, kind);
  if (state.response) return state.response;

  try {
    const upstream = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) throw new Error(`CoinPaprika HTTP ${upstream.status}`);

    const sourceData = await upstream.json();
    const data = transform(sourceData);
    await saveCache(state.key, data, kind);

    return json(data, 200, {
      "x-nova-cache": "MISS",
      "x-nova-age": "0"
    });
  } catch (error) {
    if (state.cached && state.age <= STALE[kind]) {
      return staleResponse(state.cached, state.age, error);
    }
    return json({
      ok: false,
      error: "دادهٔ بازار از منبع فعلی دریافت نشد.",
      detail: String(error).slice(0, 180),
      upstream: "CoinPaprika"
    }, 503, { "retry-after": "60" });
  }
}

function finiteOrNull(value) {
  const n = Number(value);
  return value !== null && value !== undefined && value !== "" && Number.isFinite(n)
    ? n
    : null;
}

function globalShape(g) {
  if (!g || typeof g !== "object") throw new Error("پاسخ نمای کلی بازار نامعتبر است");
  const marketCap = finiteOrNull(g.market_cap_usd);
  const volume = finiteOrNull(g.volume_24h_usd);
  const dominance = finiteOrNull(g.bitcoin_dominance_percentage);
  const change = finiteOrNull(g.market_cap_change_24h);

  if (marketCap === null || volume === null) {
    throw new Error("فیلدهای اصلی نمای کلی بازار معتبر نیستند");
  }

  return {
    data: {
      total_market_cap: { usd: marketCap },
      total_volume: { usd: volume },
      market_cap_percentage: { btc: dominance },
      market_cap_change_percentage_24h_usd: change
    }
  };
}

// CoinPaprika /tickers returns quotes.USD fields.
// Flat-field fallback is retained only for compatible alternate sources.
function pick(q, flat, nested) {
  const nestedValue = q?.quotes?.USD?.[nested];
  if (nestedValue !== null && nestedValue !== undefined) return finiteOrNull(nestedValue);
  return finiteOrNull(q?.[flat]);
}

function marketShape(list) {
  if (!Array.isArray(list)) throw new Error("پاسخ فهرست بازار نامعتبر است");

  return {
    data: list.map(c => {
      if (!c || typeof c !== "object") throw new Error("رکورد بازار نامعتبر است");

      const price = pick(c, "price", "price");
      if (price === null || price <= 0) {
        throw new Error(`قیمت معتبر برای ${String(c.id || "دارایی ناشناس")} دریافت نشد`);
      }

      return {
        id: String(c.id || ""),
        name: String(c.name || ""),
        symbol: String(c.symbol || ""),
        image: null,
        current_price: price,
        market_cap: pick(c, "market_cap", "market_cap"),
        total_volume: pick(c, "volume_24h", "volume_24h"),
        market_cap_rank: finiteOrNull(c.rank),
        price_change_percentage_1h_in_currency: pick(c, "percent_change_1h", "percent_change_1h"),
        price_change_percentage_24h: pick(c, "percent_change_24h", "percent_change_24h"),
        price_change_percentage_7d_in_currency: pick(c, "percent_change_7d", "percent_change_7d"),
        circulating_supply: finiteOrNull(c.circulating_supply),
        max_supply: finiteOrNull(c.max_supply),
        ath: pick(c, "ath_price", "ath_price")
      };
    })
  };
}

const STABLES = new Set(["USDT","USDC","BUSD","FDUSD","TUSD","DAI","USDD","USDP","GUSD","FRAX","USDE","USD1","PYUSD","EURC"]);
const SYMBOL_ALIASES = { XBT: "BTC", MIOTA: "IOTA", BCC: "BCH", BCHABC: "BCH" };
const QUOTE_PRIORITY = ["USDT", "USDC", "FDUSD", "USD", "BTC", "ETH"];
const TF = {
  "1h": { binance: "1h", okx: "1H", seconds: 3600, count: 168, fresh: 300, cache: "h1" },
  "1d": { binance: "1d", okx: "1Dutc", seconds: 86400, count: 180, fresh: 1800, cache: "d1" },
  "1w": { binance: "1w", okx: "1Wutc", seconds: 604800, count: 110, fresh: 7200, cache: "w1" }
};
const STALE_SECONDS = 7 * 86400;
const KV_TTL = 8 * 86400;

function cleanSymbol(value) {
  const raw = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const base = SYMBOL_ALIASES[raw] || raw;
  return /^[A-Z0-9]{2,15}$/.test(base) && !STABLES.has(base) ? base : null;
}
function validPrices(prices, min = 15) {
  const sorted = prices
    .filter(x => Array.isArray(x) && Number.isFinite(Number(x[0])) && Number.isFinite(Number(x[1])) && Number(x[1]) > 0)
    .map(x => [Number(x[0]), Number(x[1])])
    .sort((a, b) => a[0] - b[0]);
  const unique = [];
  for (const point of sorted) if (!unique.length || unique[unique.length - 1][0] !== point[0]) unique.push(point);
  if (unique.length < min) throw new Error(`کندل معتبر کافی نیست (${unique.length})`);
  return unique;
}
async function getJson(url, provider, timeout = 11000) {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 100);
    throw new Error(`${provider} HTTP ${response.status}${body ? `: ${body}` : ""}`);
  }
  return response.json();
}

// Cache history and exchange metadata in KV when the HISTORY_KV binding exists.
// The edge Cache API remains a safe fallback until the KV binding is configured.
async function cacheRead(env, key) {
  if (env.HISTORY_KV) {
    try {
      const raw = await env.HISTORY_KV.get(key);
      if (raw) {
        const record = JSON.parse(raw);
        if (record && record.storedAt && record.data) return { data: record.data, age: Math.max(0, Math.floor((Date.now() - record.storedAt) / 1000)), backend: "Cloudflare KV" };
      }
    } catch (_) { /* fall through to edge cache */ }
  }
  try {
    const keyUrl = new URL("https://nova-cache.invalid/" + encodeURIComponent(key));
    const cached = await caches.default.match(new Request(keyUrl));
    if (cached) {
      const record = await cached.json();
      if (record?.storedAt && record?.data) return { data: record.data, age: Math.max(0, Math.floor((Date.now() - record.storedAt) / 1000)), backend: "Edge Cache" };
    }
  } catch (_) { /* cache miss */ }
  return null;
}
async function cacheWrite(env, key, data) {
  const record = JSON.stringify({ storedAt: Date.now(), data });
  if (env.HISTORY_KV) {
    try { await env.HISTORY_KV.put(key, record, { expirationTtl: KV_TTL }); } catch (_) { /* edge cache fallback below */ }
  }
  try {
    const cacheKey = new Request(new URL("https://nova-cache.invalid/" + encodeURIComponent(key)));
    await caches.default.put(cacheKey, new Response(record, { headers: { "content-type": "application/json", "cache-control": `public, max-age=${KV_TTL}` } }));
  } catch (_) { /* KV write may still have succeeded */ }
}

async function getBinanceExchangeInfo() {
  const cacheKey = new Request("https://nova-cache.invalid/binance-exchange-info-v1");
  const cached = await caches.default.match(cacheKey);
  if (cached) {
    const saved = Number(cached.headers.get("x-stored-at") || 0);
    if (saved && Date.now() - saved < 6 * 3600 * 1000) return cached.json();
  }
  const errors = [];
  let info = null;
  for (const host of ["https://data-api.binance.vision", "https://api.binance.com"]) {
    try {
      info = await getJson(`${host}/api/v3/exchangeInfo`, "Binance exchangeInfo", 15000);
      if (!Array.isArray(info.symbols)) throw new Error("exchangeInfo ساختار نامعتبر دارد");
      break;
    } catch (error) { errors.push(String(error).slice(0, 140)); }
  }
  if (!info) throw new Error(errors.join(" | "));
  await caches.default.put(cacheKey, new Response(JSON.stringify(info), { headers: { "content-type": "application/json", "x-stored-at": String(Date.now()), "cache-control": "public, max-age=21600" } }));
  return info;
}
function providerMatch(market, provider) {
  const id = String(market.exchange_id || "").toLowerCase();
  const name = String(market.exchange_name || "").toLowerCase();
  if (provider === "Binance") return id === "binance" || name.includes("binance");
  if (provider === "OKX") return id === "okx" || id === "okex" || name.includes("okx") || name.includes("okex");
  return id.includes("coinbase") || name.includes("coinbase");
}
async function getCoinMarkets(env, coinId) {
  const key = `nova:coin-markets:v1:${coinId}`;
  const cached = await cacheRead(env, key);
  if (cached && cached.age <= 900) return cached.data;
  try {
    const markets = await getJson(`${API}/coins/${encodeURIComponent(coinId)}/markets?quotes=USD`, "CoinPaprika coin markets", 15000);
    if (!Array.isArray(markets)) throw new Error("CoinPaprika markets ساختار نامعتبر دارد");
    await cacheWrite(env, key, markets);
    return markets;
  } catch (error) {
    if (cached && cached.age <= 86400) return cached.data;
    throw error;
  }
}
function exactPair(markets, provider, base) {
  const candidates = markets.filter(m => providerMatch(m, provider) && m.category === "Spot" && m.outlier !== true && typeof m.pair === "string");
  candidates.sort((a, b) => {
    const qa = String(a.pair).split(/[/-]/)[1] || "";
    const qb = String(b.pair).split(/[/-]/)[1] || "";
    const pa = QUOTE_PRIORITY.indexOf(qa), pb = QUOTE_PRIORITY.indexOf(qb);
    if ((pa < 0 ? 99 : pa) !== (pb < 0 ? 99 : pb)) return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb);
    return Number(b.adjusted_volume_24h_share || b.reported_volume_24h_share || 0) - Number(a.adjusted_volume_24h_share || a.reported_volume_24h_share || 0);
  });
  for (const market of candidates) {
    const parts = String(market.pair).split(/[/-]/);
    if (parts.length === 2 && parts[0].toUpperCase() === base && QUOTE_PRIORITY.includes(parts[1].toUpperCase())) return { pair: parts[0].toUpperCase() + "/" + parts[1].toUpperCase(), market };
  }
  throw new Error(`CoinPaprika برای همین شناسه دارایی، جفت اسپات ${provider} پیدا نکرد`);
}
async function resolveBinanceSymbol(base, coinId, env) {
  const markets = await getCoinMarkets(env, coinId);
  const mapped = exactPair(markets, "Binance", base);
  const symbol = mapped.pair.replace("/", "");
  const info = await getBinanceExchangeInfo();
  const match = info.symbols.find(s => s.symbol === symbol && s.baseAsset === base && s.status === "TRADING" && s.isSpotTradingAllowed !== false);
  if (!match) throw new Error(`جفت دقیق ${mapped.pair} برای ${coinId} در Binance فعال نیست`);
  return symbol;
}
function intervalMs(interval) { return TF[interval].seconds * 1000; }
async function fetchBinance(base, interval, coinId, env) {
  const cfg = TF[interval];
  const symbol = await resolveBinanceSymbol(base, coinId, env);
  const end = Date.now();
  const start = end - cfg.seconds * cfg.count * 1000;
  const step = intervalMs(interval);
  let cursor = start, rows = [], pages = 0;
  while (cursor < end && pages++ < 5) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${cfg.binance}&startTime=${cursor}&endTime=${end}&limit=1000`;
    const page = await getJson(url, "Binance klines");
    if (!Array.isArray(page)) throw new Error("Binance klines ساختار نامعتبر دارد");
    if (!page.length) break;
    rows.push(...page);
    const lastOpen = Number(page[page.length - 1]?.[0]);
    if (!Number.isFinite(lastOpen) || lastOpen < cursor) break;
    cursor = lastOpen + step;
    if (page.length < 1000) break;
  }
  const prices = validPrices(rows.filter(k => Number(k[6]) <= end).map(k => [k[0], k[4]])).slice(-cfg.count);
  return { prices, source: "Binance", symbol, interval, pages };
}
async function getOKXInstruments() {
  const info = await getJson("https://www.okx.com/api/v5/public/instruments?instType=SPOT", "OKX instruments", 15000);
  if (info.code !== "0" || !Array.isArray(info.data)) throw new Error(`OKX instruments ${info.code || "invalid"}`);
  return info.data;
}
async function fetchOKX(base, interval, coinId, env) {
  const cfg = TF[interval];
  const markets = await getCoinMarkets(env, coinId);
  const mapped = exactPair(markets, "OKX", base);
  const expectedInst = mapped.pair.replace("/", "-");
  const instruments = await getOKXInstruments();
  const match = instruments.find(x => x.instId === expectedInst && x.baseCcy === base && x.state === "live");
  if (!match) throw new Error(`جفت دقیق ${mapped.pair} برای ${coinId} در OKX فعال نیست`);
  const instId = match.instId;
  let after = "", rows = [], pages = 0;
  while (rows.length < cfg.count && pages++ < 5) {
    const query = new URLSearchParams({ instId, bar: cfg.okx, limit: "100" });
    if (after) query.set("after", after);
    const result = await getJson(`https://www.okx.com/api/v5/market/history-candles?${query}`, "OKX history candles");
    if (result.code !== "0" || !Array.isArray(result.data)) throw new Error(`OKX history ${result.code || "invalid"}`);
    if (!result.data.length) break;
    rows.push(...result.data);
    const oldest = Math.min(...result.data.map(x => Number(x[0])).filter(Number.isFinite));
    if (!Number.isFinite(oldest) || (after && oldest >= Number(after))) break;
    after = String(oldest);
    if (result.data.length < 100) break;
  }
  const prices = validPrices(rows.filter(k => k[8] === undefined || String(k[8]) === "1").map(k => [k[0], k[4]])).slice(-cfg.count);
  return { prices, source: "OKX", symbol: instId, interval, pages };
}
async function getCoinbaseProducts() {
  const products = await getJson("https://api.exchange.coinbase.com/products", "Coinbase products", 15000);
  if (!Array.isArray(products)) throw new Error("Coinbase products ساختار نامعتبر دارد");
  return products;
}
async function fetchCoinbase(base, interval, coinId, env) {
  if (interval === "1w") throw new Error("Coinbase بازه هفتگی مستقیم ندارد");
  const cfg = TF[interval];
  const markets = await getCoinMarkets(env, coinId);
  const mapped = exactPair(markets, "Coinbase", base);
  const expectedProduct = mapped.pair.replace("/", "-");
  const products = await getCoinbaseProducts();
  const match = products.find(p => p.id === expectedProduct && p.base_currency === base && p.status === "online");
  if (!match) throw new Error(`جفت دقیق ${mapped.pair} برای ${coinId} در Coinbase فعال نیست`);
  const product = match.id;
  const granularity = interval === "1h" ? 3600 : 86400;
  const end = Date.now(), start = end - cfg.seconds * cfg.count * 1000;
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/candles?granularity=${granularity}&start=${encodeURIComponent(new Date(start).toISOString())}&end=${encodeURIComponent(new Date(end).toISOString())}`;
  const rows = await getJson(url, "Coinbase candles");
  if (!Array.isArray(rows)) throw new Error("Coinbase candles ساختار نامعتبر دارد");
  const prices = validPrices(rows.map(k => [Number(k[0]) * 1000, k[4]]).filter(k => k[0] >= start)).slice(-cfg.count);
  return { prices, source: "Coinbase", symbol: product, interval, pages: 1 };
}
async function fetchHistory(base, interval, coinId, env) {
  const errors = [];
  for (const provider of [fetchBinance, fetchOKX, fetchCoinbase]) {
    try {
      const data = await provider(base, interval, coinId, env);
      return { ...data, updated_at: new Date().toISOString(), count: data.prices.length };
    } catch (error) { errors.push(String(error).slice(0, 240)); }
  }
  throw new Error(errors.join(" || "));
}
async function getHistory(request, env, id, interval, requestedSymbol) {
  const base = cleanSymbol(requestedSymbol);
  if (!base) return json({ ok: false, error: "نماد ارسالی معتبر نیست؛ نماد بازار لازم است.", coin_id: id }, 400);
  const cfg = TF[interval];
  const key = `nova:history:v47:${base}:${interval}`;
  const cached = await cacheRead(env, key);
  if (cached && cached.age <= cfg.fresh) {
    return json({ ...cached.data, coin_id: id, cache: "HIT", cache_backend: cached.backend, cache_age_seconds: cached.age }, 200, { "x-nova-cache": "HIT" });
  }
  try {
    const data = await fetchHistory(base, interval, id, env);
    await cacheWrite(env, key, data);
    return json({ ...data, coin_id: id, cache: "MISS", cache_backend: env.HISTORY_KV ? "Cloudflare KV" : "Edge Cache fallback" }, 200, { "x-nova-cache": "MISS", "x-nova-source": data.source });
  } catch (error) {
    if (cached && cached.age <= STALE_SECONDS) {
      return json({ ...cached.data, coin_id: id, cache: "STALE", cache_backend: cached.backend, cache_age_seconds: cached.age, warning: "منبع زنده پاسخ نداد؛ آخرین تاریخچه معتبر ذخیره‌شده استفاده شد." }, 200, { "x-nova-cache": "STALE", "x-nova-age": String(cached.age) });
    }
    return json({ ok: false, error: "تاریخچه از هیچ‌یک از منابع عمومی دریافت نشد و داده ذخیره‌شده معتبری هم وجود ندارد.", coin_id: id, symbol: base, interval, providers_error: String(error).slice(0, 1000), kv_bound: Boolean(env.HISTORY_KV) }, 503, { "retry-after": "120" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PUBLIC_CORS });
    if (request.method !== "GET") return json({ ok: false, error: "Method not allowed" }, 405, { allow: "GET, OPTIONS" });

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "4.7-kv-history-symbol-resolution",
        data_source: "CoinPaprika market overview and coin-specific markets + verified Binance/OKX/Coinbase candles",
        routes: ["/api/global", "/api/markets", "/api/history/{coin-id}?interval=1h|1d|1w"],
        history_intervals: ["1h", "1d", "1w"],
        history_providers: ["Binance", "OKX", "Coinbase"],
        history_cache: env.HISTORY_KV ? "Cloudflare KV with Edge Cache fallback" : "Edge Cache fallback; bind HISTORY_KV to enable persistent KV",
        kv_bound: Boolean(env.HISTORY_KV),
        trading_enabled: false,
        timestamp: new Date().toISOString()
      });
    }
    if (url.pathname === "/api/global") return getCoinPaprika(request, "/global", `${API}/global`, "global", globalShape);
    if (url.pathname === "/api/markets" || url.pathname === "/api/market") return getCoinPaprika(request, "/markets", `${API}/tickers?quotes=USD`, "markets", marketShape);
    if (url.pathname.startsWith("/api/history/")) {
      let id;
      try { id = decodeURIComponent(url.pathname.slice("/api/history/".length)); }
      catch { return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400); }
      if (!/^[a-z0-9-]{1,80}$/i.test(id)) return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400);
      const interval = url.searchParams.get("interval") || "1d";
      if (!TF[interval]) return json({ ok: false, error: "بازه نامعتبر است؛ 1h یا 1d یا 1w" }, 400);
      return getHistory(request, env, id, interval, url.searchParams.get("symbol"));
    }
    if (url.pathname.startsWith("/api/")) return json({ ok: false, error: "API route not found" }, 404);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
  }
};
