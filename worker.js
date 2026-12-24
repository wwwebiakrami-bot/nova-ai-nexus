const API = "https://api.coinpaprika.com/v1";

const FRESH = { global: 1800, markets: 1800, history: 3600 };
const STALE = { global: 86400, markets: 86400, history: 172800 };
const API_FRESH = { global: 1800, markets: 1800 };
const API_STALE = { global: 7 * 86400, markets: 7 * 86400 };
let PAPRIKA_COOLDOWN_UNTIL = 0;
const API_COOLDOWN_KEY = "nova:coinpaprika:quota-cooldown:v413";
const inFlight = new Map();
function dedupe(key, fn) {
  if (inFlight.has(key)) return inFlight.get(key);
  const promise = Promise.resolve().then(fn).finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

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

async function getCoinPaprika(request, env, path, url, kind, transform) {
  const key = `nova:api:v411:${kind}`;
  const cached = await cacheRead(env, key);
  if (cached && cached.age <= API_FRESH[kind]) {
    return json({ ...cached.data, cache: "HIT", cache_backend: cached.backend, cache_age_seconds: cached.age }, 200, { "x-nova-cache": "HIT" });
  }

  // A 402 means the monthly provider quota is exhausted. Do not keep
  // retrying the same upstream endpoint on every browser refresh.
  let cooldownUntil = PAPRIKA_COOLDOWN_UNTIL;
  if (env.HISTORY_KV) {
    try { cooldownUntil = Math.max(cooldownUntil, Number(await env.HISTORY_KV.get(API_COOLDOWN_KEY)) || 0); } catch (_) {}
  }
  if (cooldownUntil > Date.now()) {
    if (cached && cached.age <= API_STALE[kind]) {
      return json({ ...cached.data, cache: "STALE", cache_backend: cached.backend, cache_age_seconds: cached.age, warning: "سهمیه منبع موقتاً تمام شده؛ آخرین داده ذخیره‌شده نمایش داده می‌شود." }, 200, { "x-nova-cache": "STALE", "retry-after": String(Math.ceil((cooldownUntil-Date.now())/1000)) });
    }
    return json({ ok:false, error:"سهمیه ماهانه CoinPaprika تمام شده است؛ برای جلوگیری از مصرف بیشتر، درخواست موقتاً متوقف شده است.", retry_after_seconds:Math.ceil((cooldownUntil-Date.now())/1000), kv_bound:Boolean(env.HISTORY_KV) }, 503, { "retry-after": String(Math.ceil((cooldownUntil-Date.now())/1000)) });
  }

  try {
    const upstream = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000) });
    if (!upstream.ok) {
      const body = (await upstream.text()).slice(0, 180);
      if (upstream.status === 402) {
        PAPRIKA_COOLDOWN_UNTIL = Date.now() + 28 * 86400 * 1000;
        if (env.HISTORY_KV) {
          try { await env.HISTORY_KV.put(API_COOLDOWN_KEY, String(PAPRIKA_COOLDOWN_UNTIL), { expirationTtl: 28 * 86400 }); } catch (_) {}
        }
      }
      throw new Error(`CoinPaprika HTTP ${upstream.status}${body ? `: ${body}` : ""}`);
    }
    const data = transform(await upstream.json());
    const backend = await cacheWrite(env, key, data);
    return json({ ...data, cache: "MISS", cache_backend: backend }, 200, { "x-nova-cache": "MISS", "x-nova-source": "CoinPaprika" });
  } catch (error) {
    if (cached && cached.age <= API_STALE[kind]) {
      return json({ ...cached.data, cache: "STALE", cache_backend: cached.backend, cache_age_seconds: cached.age, warning: String(error).slice(0, 180) }, 200, { "x-nova-cache": "STALE" });
    }
    return json({ ok:false, error:"داده بازار از CoinPaprika دریافت نشد.", detail:String(error).slice(0, 240), upstream:"CoinPaprika", kv_bound:Boolean(env.HISTORY_KV) }, 503, { "retry-after": "3600" });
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

  const data = list.flatMap(c => {
    if (!c || typeof c !== "object") return [];
    const price = pick(c, "price", "price");
    const id = String(c.id || "");
    const symbol = String(c.symbol || "");
    if (!id || !symbol || price === null || price <= 0) return [];
    return [{
      id, name: String(c.name || symbol), symbol, image: null,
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
    }];
  });
  if (!data.length) throw new Error("هیچ رکورد معتبر قیمتی در پاسخ بازار وجود ندارد");
  return { data };
}

const STABLES = new Set(["USDT","USDC","BUSD","FDUSD","TUSD","DAI","USDD","USDP","GUSD","FRAX","USDE","USD1","PYUSD","EURC"]);
const SYMBOL_ALIASES = { XBT: "BTC", MIOTA: "IOTA", BCC: "BCH", BCHABC: "BCH" };
const QUOTE_PRIORITY = ["USDT", "USDC", "FDUSD", "USD", "BTC", "ETH"];
const TF = {
  "1h": { seconds: 3600, count: 24, fresh: 3600, cache: "h1" },
  "1d": { seconds: 86400, count: 180, fresh: 21600, cache: "d1" },
  "1w": { seconds: 604800, count: 52, fresh: 86400, cache: "w1" }
};
const STALE_SECONDS = 7 * 86400;
const KV_TTL = 8 * 86400;

function cleanSymbol(value) {
  const raw = String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const base = SYMBOL_ALIASES[raw] || raw;
  return /^[A-Z0-9]{2,15}$/.test(base) ? base : null;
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
  let backend = "Edge Cache";
  if (env.HISTORY_KV) {
    try {
      await env.HISTORY_KV.put(key, record, { expirationTtl: KV_TTL });
      backend = "Cloudflare KV";
    } catch (_) { /* keep edge cache as an explicit fallback */ }
  }
  try {
    const cacheKey = new Request(new URL("https://nova-cache.invalid/" + encodeURIComponent(key)));
    await caches.default.put(cacheKey, new Response(record, { headers: { "content-type": "application/json", "cache-control": `public, max-age=${KV_TTL}` } }));
  } catch (_) { /* KV may still have succeeded */ }
  return backend;
}

const KRAKEN_API = "https://api.kraken.com/0/public";
const KRAKEN_INTERVAL = { "1h": 60, "1d": 1440, "1w": 10080 };
const KRAKEN_COUNT = { "1h": 24, "1d": 180, "1w": 52 };
const KRAKEN_SYMBOL_ALIASES = { BTC: "XBT", DOGE: "XDG" };

async function getKrakenPair(base) {
  const key = "nova:kraken:asset-pairs:v1";
  let cached = await cacheRead({ HISTORY_KV: null }, key);
  let pairs = cached?.age < 86400 ? cached.data : null;
  if (!pairs) {
    const payload = await dedupe("kraken:asset-pairs", () => getJson(`${KRAKEN_API}/AssetPairs`, "Kraken AssetPairs", 12000));
    if (payload.error?.length) throw new Error(`Kraken AssetPairs: ${payload.error.join(", ")}`);
    pairs = payload.result;
    if (!pairs || typeof pairs !== "object") throw new Error("Kraken AssetPairs response invalid");
    await cacheWrite({ HISTORY_KV: null }, key, pairs);
  }
  const wanted = KRAKEN_SYMBOL_ALIASES[base] || base;
  const matches = Object.entries(pairs).filter(([key, p]) => {
    const ws = String(p.wsname || "").toUpperCase();
    const alt = String(p.altname || key).toUpperCase();
    const baseFromWs = ws.split("/")[0];
    const quoteFromWs = ws.split("/")[1];
    return (baseFromWs === wanted && quoteFromWs === "USD") ||
      (alt === `${wanted}USD`) || (key.toUpperCase() === `${wanted}ZUSD`);
  });
  const enabled = matches.find(([, p]) => !p.status || p.status === "online");
  if (!enabled) throw new Error(`Kraken جفت دلاری فعالی برای ${base} ندارد`);
  return String(enabled[1].altname || enabled[0]);
}

async function fetchKrakenHistory(interval, base) {
  const pair = await getKrakenPair(base);
  const minutes = KRAKEN_INTERVAL[interval];
  const url = `${KRAKEN_API}/OHLC?pair=${encodeURIComponent(pair)}&interval=${minutes}`;
  const payload = await dedupe(`kraken:ohlc:${pair}:${minutes}`, () => getJson(url, "Kraken OHLC", 15000));
  if (payload.error?.length) throw new Error(`Kraken OHLC: ${payload.error.join(", ")}`);
  const result = payload.result || {};
  const resultKey = Object.keys(result).find(k => k !== "last");
  const rows = resultKey ? result[resultKey] : null;
  if (!Array.isArray(rows)) throw new Error(`Kraken برای جفت ${pair} تاریخچه برنگرداند`);
  // Kraken's final OHLC row is the currently-forming candle; exclude it.
  const complete = rows.slice(0, -1);
  const points = validPrices(complete.map(row => [Number(row[0]) * 1000, Number(row[4])]), interval === "1h" ? 12 : 15);
  const selected = points.slice(-KRAKEN_COUNT[interval]);
  return {
    prices: selected,
    source: "Kraken Spot OHLC (public API)",
    symbol: base,
    interval,
    pair,
    pages: 1,
    count: selected.length,
    data_kind: "exchange OHLC close prices; last incomplete candle excluded",
    provider_interval_minutes: minutes,
    updated_at: new Date().toISOString()
  };
}

async function fetchHistory(base, interval) {
  return fetchKrakenHistory(interval, base);
}
async function getHistory(request, env, id, interval, requestedSymbol) {
  const base = cleanSymbol(requestedSymbol);
  if (!base) return json({ ok: false, error: "نماد ارسالی معتبر نیست؛ نماد بازار لازم است.", coin_id: id }, 400);
  const cfg = TF[interval];
  const key = `nova:history:v413:kraken:${base}:${interval}`;
  const cached = await cacheRead(env, key);
  if (cached && cached.age <= cfg.fresh) {
    return json({ ...cached.data, coin_id: id, cache: "HIT", cache_backend: cached.backend, cache_age_seconds: cached.age }, 200, { "x-nova-cache": "HIT" });
  }
  return dedupe(`history:${base}:${interval}`, async () => {
    try {
      const data = await fetchHistory(base, interval);
      const backend = await cacheWrite(env, key, data);
      return json({ ...data, coin_id: id, cache: "MISS", cache_backend: backend }, 200, { "x-nova-cache": "MISS", "x-nova-source": "Kraken" });
    } catch (error) {
      const freshCached = await cacheRead(env, key);
      if (freshCached && freshCached.age <= STALE_SECONDS) {
        return json({ ...freshCached.data, coin_id: id, cache: "STALE", cache_backend: freshCached.backend, cache_age_seconds: freshCached.age, warning: "Kraken پاسخ نداد؛ آخرین تاریخچه معتبر ذخیره‌شده استفاده شد." }, 200, { "x-nova-cache": "STALE", "x-nova-age": String(freshCached.age) });
      }
      return json({ ok: false, error: "تاریخچه از Kraken دریافت نشد و داده ذخیره‌شده معتبری هم وجود ندارد.", coin_id: id, symbol: base, interval, history_source_error: String(error).slice(0, 500), kv_bound: Boolean(env.HISTORY_KV) }, 503, { "retry-after": "300" });
    }
  });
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
        version: "4.14-kraken-history-primary",
        data_source: "CoinPaprika global/market snapshots; Kraken public Spot OHLC for price history (CoinPaprika historical endpoint removed)",
        routes: ["/api/global", "/api/markets", "/api/history/{coin-id}?interval=1h|1d|1w"],
        history_intervals: ["1h", "1d", "1w"],
        history_limits: { "1h": "last 24 hours", "1d": "up to 180 days requested; free plan supports up to 1 year", "1w": "up to 52 weekly points aggregated by provider interval 7d" },
        history_providers: ["Kraken Spot public OHLC"],
        history_provider_mode: "Kraken primary; CoinPaprika historical API is not called",
        history_cache: env.HISTORY_KV ? "KV plus Edge Cache" : "Edge Cache only; HISTORY_KV is not configured",
        api_cache_fresh_seconds: API_FRESH,
        api_cache_stale_seconds: API_STALE,
        kv_bound: Boolean(env.HISTORY_KV),
        trading_enabled: false,
        timestamp: new Date().toISOString()
      });
    }
    if (url.pathname === "/api/global") return getCoinPaprika(request, env, "/global", `${API}/global`, "global", globalShape);
    if (url.pathname === "/api/markets" || url.pathname === "/api/market") return getCoinPaprika(request, env, "/markets", `${API}/tickers?quotes=USD`, "markets", marketShape);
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
