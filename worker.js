const API = "https://api.coinpaprika.com/v1";
const FRESH = { global: 180, markets: 180, history: 3600 };
const STALE = { global: 21600, markets: 21600, history: 172800 };
const HISTORY_COOLDOWN_SECONDS = 120;
const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-max-age": "86400",
  "access-control-allow-headers": "content-type"
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...cors,
      ...headers
    }
  });
}

function cacheKey(request, path) {
  const u = new URL(request.url);
  u.pathname = "/__nova_cache" + path;
  u.search = "";
  return new Request(u.toString());
}

async function readCache(request, path, kind) {
  const cache = caches.default;
  const key = cacheKey(request, path);
  const cached = await cache.match(key);
  const stored = cached ? Number(cached.headers.get("x-nova-stored-at") || 0) : 0;
  const age = cached ? Math.max(0, Math.floor((Date.now() - stored) / 1000)) : Infinity;
  if (cached && age <= FRESH[kind]) {
    const headers = new Headers(cached.headers);
    headers.set("x-nova-cache", "HIT");
    headers.set("x-nova-age", String(age));
    return { response: new Response(cached.body, { status: 200, headers }), cached, age, key };
  }
  return { response: null, cached, age, key };
}

async function saveCache(key, data) {
  await caches.default.put(key, new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=172800",
      "x-nova-stored-at": String(Date.now())
    }
  }));
}

async function isInCooldown(request, symbol) {
  const key = cacheKey(request, `/history-cooldown/${symbol}`);
  const cached = await caches.default.match(key);
  return Boolean(cached);
}

async function setCooldown(request, symbol, details) {
  const key = cacheKey(request, `/history-cooldown/${symbol}`);
  await caches.default.put(key, new Response(JSON.stringify({ at: Date.now(), details }), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${HISTORY_COOLDOWN_SECONDS}`
    }
  }));
}

async function getCoinPaprika(request, path, url, kind, transform) {
  const state = await readCache(request, path, kind);
  if (state.response) return state.response;
  try {
    const upstream = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "NOVA-AI-NEXUS/4.4.5" },
      signal: AbortSignal.timeout(12000)
    });
    if (!upstream.ok) throw new Error(`CoinPaprika HTTP ${upstream.status}`);
    const data = transform(await upstream.json());
    await saveCache(state.key, data);
    return json(data, 200, { "x-nova-cache": "MISS", "x-nova-age": "0" });
  } catch (error) {
    if (state.cached && state.age <= STALE[kind]) {
      const headers = new Headers(state.cached.headers);
      headers.set("x-nova-cache", "STALE");
      headers.set("x-nova-age", String(state.age));
      headers.set("x-nova-upstream-error", String(error).slice(0, 120));
      return new Response(state.cached.body, { status: 200, headers });
    }
    return json({
      ok: false,
      error: "دادهٔ بازار از منبع فعلی دریافت نشد.",
      detail: String(error).slice(0, 180),
      upstream: "CoinPaprika"
    }, 503, { "retry-after": "60" });
  }
}

function globalShape(g) {
  return { data: {
    total_market_cap: { usd: g.market_cap_usd },
    total_volume: { usd: g.volume_24h_usd },
    market_cap_percentage: { btc: g.bitcoin_dominance_percentage },
    market_cap_change_percentage_24h_usd: g.market_cap_change_24h
  }};
}

function marketShape(list) {
  if (!Array.isArray(list)) throw new Error("پاسخ فهرست بازار نامعتبر است");
  return { data: list.map(c => {
    const q = c.quotes && c.quotes.USD ? c.quotes.USD : {};
    return {
      id: c.id, name: c.name, symbol: c.symbol, image: null,
      current_price: q.price, market_cap: q.market_cap, total_volume: q.volume_24h,
      market_cap_rank: c.rank,
      price_change_percentage_1h_in_currency: q.percent_change_1h,
      price_change_percentage_24h: q.percent_change_24h,
      price_change_percentage_7d_in_currency: q.percent_change_7d,
      circulating_supply: c.circulating_supply, max_supply: c.max_supply,
      ath: q.ath_price
    };
  }) };
}

function symbolFromCoinId(id) {
  const prefix = String(id).split("-")[0].toUpperCase();
  const overrides = { XBT: "BTC", MIOTA: "IOTA" };
  const base = overrides[prefix] || prefix;
  if (!/^[A-Z0-9]{2,15}$/.test(base)) return null;
  if (["USDT", "USDC", "BUSD", "FDUSD", "TUSD", "DAI"].includes(base)) return null;
  return base;
}

async function fetchJson(url, provider) {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "NOVA-AI-NEXUS/4.4.5" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 120);
    throw new Error(`${provider} HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  return response.json();
}

async function fetchBinanceKlines(base) {
  const symbol = `${base}USDT`;
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  const errors = [];
  for (const host of hosts) {
    try {
      const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=60`;
      const rows = await fetchJson(url, "Binance");
      if (!Array.isArray(rows) || rows.length < 15) throw new Error("تعداد کندل‌های دریافتی کافی نیست.");
      const prices = rows.map(k => [Number(k[0]), Number(k[4])])
        .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0)
        .sort((a, b) => a[0] - b[0]);
      if (prices.length < 15) throw new Error("دادهٔ قیمت معتبر کافی نیست.");
      return { prices, source: "Binance daily historical candles", symbol };
    } catch (error) {
      errors.push(`${new URL(host).host}: ${String(error).slice(0, 110)}`);
    }
  }
  throw new Error(errors.join(" | "));
}

async function fetchOKXHistory(base) {
  const instId = `${base}-USDT`;
  const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(instId)}&bar=1Dutc&limit=100`;
  const payload = await fetchJson(url, "OKX");
  if (payload?.code !== "0" || !Array.isArray(payload?.data)) {
    throw new Error(`OKX پاسخ معتبر نداد: ${String(payload?.msg || payload?.code || "unknown")}`);
  }
  const prices = payload.data.map(row => [Number(row[0]), Number(row[4])])
    .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0)
    .sort((a, b) => a[0] - b[0]);
  if (prices.length < 15) throw new Error(`تعداد نقاط تاریخچه OKX کافی نیست: ${prices.length}`);
  return { prices, source: "OKX daily historical candles", symbol: base };
}

async function fetchCoinbaseHistory(base) {
  const products = [`${base}-USD`, `${base}-USDT`];
  const errors = [];
  for (const product of products) {
    try {
      const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/candles?granularity=86400`;
      const rows = await fetchJson(url, "Coinbase");
      if (!Array.isArray(rows)) throw new Error("ساختار پاسخ کندل معتبر نیست.");
      // Coinbase row: [time(seconds), low, high, open, close, volume].
      const prices = rows.map(row => [Number(row[0]) * 1000, Number(row[4])])
        .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0)
        .sort((a, b) => a[0] - b[0]);
      if (prices.length < 15) throw new Error(`تعداد کندل‌های Coinbase کافی نیست: ${prices.length}`);
      return { prices, source: "Coinbase Exchange daily candles", symbol: product };
    } catch (error) {
      errors.push(`${product}: ${String(error).slice(0, 100)}`);
    }
  }
  throw new Error(errors.join(" | "));
}

async function fetchCoinPaprikaHistory(id) {
  const start = new Date(Date.now() - 65 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const url = `${API}/tickers/${encodeURIComponent(id)}/historical?start=${start}&interval=1d`;
  const rows = await fetchJson(url, "CoinPaprika");
  if (!Array.isArray(rows)) throw new Error("ساختار تاریخچه CoinPaprika معتبر نیست.");
  const prices = rows.map(row => [Date.parse(row.timestamp), Number(row.price)])
    .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0)
    .sort((a, b) => a[0] - b[0]);
  if (prices.length < 15) throw new Error(`تعداد نقاط تاریخچه CoinPaprika کافی نیست: ${prices.length}`);
  return { prices, source: "CoinPaprika daily historical prices", symbol: id.split("-")[0].toUpperCase() };
}

async function getHistory(request, id) {
  const base = symbolFromCoinId(id);
  if (!base) return json({ ok: false, error: "نماد این دارایی برای دریافت تاریخچه قابل تشخیص نیست.", coin_id: id }, 404);

  const path = `/history-multi/${base}`;
  const state = await readCache(request, path, "history");
  if (state.response) return state.response;

  // Avoid repeatedly hitting all upstream providers after a complete failure.
  if (await isInCooldown(request, base)) {
    if (state.cached && state.age <= STALE.history) {
      const headers = new Headers(state.cached.headers);
      headers.set("x-nova-cache", "STALE");
      headers.set("x-nova-age", String(state.age));
      headers.set("x-nova-cooldown", "ACTIVE");
      return new Response(state.cached.body, { status: 200, headers });
    }
    return json({ ok: false, error: "درخواست تاریخچه موقتاً متوقف شده تا فشار روی منابع بیشتر نشود.", coin_id: id, symbol: base, retry_after_seconds: HISTORY_COOLDOWN_SECONDS }, 503, { "retry-after": String(HISTORY_COOLDOWN_SECONDS) });
  }

  const providers = [
    ["Binance", () => fetchBinanceKlines(base)],
    ["OKX", () => fetchOKXHistory(base)],
    ["Coinbase", () => fetchCoinbaseHistory(base)],
    ["CoinPaprika", () => fetchCoinPaprikaHistory(id)]
  ];
  const errors = [];
  for (const [name, load] of providers) {
    try {
      const data = await load();
      await saveCache(state.key, data);
      return json(data, 200, {
        "x-nova-cache": "MISS",
        "x-nova-age": "0",
        "x-nova-source": name,
        "x-nova-fallback-count": String(errors.length)
      });
    } catch (error) {
      errors.push(`${name}: ${String(error).slice(0, 160)}`);
    }
  }

  await setCooldown(request, base, errors.join(" | "));
  if (state.cached && state.age <= STALE.history) {
    const headers = new Headers(state.cached.headers);
    headers.set("x-nova-cache", "STALE");
    headers.set("x-nova-age", String(state.age));
    headers.set("x-nova-upstream-error", errors.join(" | ").slice(0, 450));
    return new Response(state.cached.body, { status: 200, headers });
  }
  return json({
    ok: false,
    error: "تاریخچه از هیچ‌یک از چهار منبع دریافت نشد.",
    coin_id: id,
    symbol: base,
    providers: errors,
    retry_after_seconds: HISTORY_COOLDOWN_SECONDS
  }, 503, { "retry-after": String(HISTORY_COOLDOWN_SECONDS) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") return json({ ok: false, error: "Method not allowed" }, 405, { allow: "GET, OPTIONS" });

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "4.4.5-coinbase-history-fallback",
        data_source: "CoinPaprika market overview + Binance, OKX, Coinbase, and CoinPaprika daily-history fallback",
        routes: ["/api/global", "/api/markets", "/api/history/{coin-id}"],
        cache: "edge cache with stale fallback and 120-second history failure cooldown",
        ai_binding_available: Boolean(env.AI),
        trading_enabled: false,
        timestamp: new Date().toISOString()
      });
    }
    if (url.pathname === "/api/global") return getCoinPaprika(request, "/global", `${API}/global`, "global", globalShape);
    if (url.pathname === "/api/markets" || url.pathname === "/api/market") return getCoinPaprika(request, "/markets", `${API}/tickers`, "markets", marketShape);

    if (url.pathname.startsWith("/api/history/")) {
      let id;
      try { id = decodeURIComponent(url.pathname.slice("/api/history/".length)); }
      catch { return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400); }
      if (!/^[a-z0-9-]{1,80}$/i.test(id)) return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400);
      return getHistory(request, id);
    }
    if (url.pathname.startsWith("/api/")) return json({ ok: false, error: "API route not found" }, 404);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
  }
};
