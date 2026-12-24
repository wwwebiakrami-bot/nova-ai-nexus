const API = "https://api.coinpaprika.com/v1";
const FRESH = { global: 180, markets: 180, history: 3600 };
const STALE = { global: 21600, markets: 21600, history: 172800 };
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
    return { response: new Response(cached.body, { status: 200, headers }), cached, age };
  }
  return { response: null, cached, age, key };
}

async function saveCache(key, data) {
  await caches.default.put(key, new Response(JSON.stringify(data), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-nova-stored-at": String(Date.now())
    }
  }));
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
  // CoinPaprika IDs normally look like btc-bitcoin, eth-ethereum, etc.
  const prefix = String(id).split("-")[0].toUpperCase();
  const overrides = {
    "XBT": "BTC",
    "MIOTA": "IOTA"
  };
  const base = overrides[prefix] || prefix;
  if (!/^[A-Z0-9]{2,15}$/.test(base)) return null;
  if (["USDT", "USDC", "BUSD", "FDUSD", "TUSD", "DAI"].includes(base)) return null;
  return base + "USDT";
}

async function fetchBinanceKlines(symbol) {
  const hosts = [
    "https://data-api.binance.vision",
    "https://api.binance.com"
  ];
  const errors = [];
  for (const host of hosts) {
    const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&limit=60`;
    try {
      const response = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 120);
        throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      const rows = await response.json();
      if (!Array.isArray(rows) || rows.length < 15) {
        throw new Error("تعداد کندل‌های دریافتی برای محاسبه شاخص‌ها کافی نیست.");
      }
      const prices = rows
        .map(k => [Number(k[0]), Number(k[4])])
        .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && p[1] > 0);
      if (prices.length < 15) throw new Error("دادهٔ قیمت معتبر کافی دریافت نشد.");
      return { prices, source: "Binance public market data", symbol };
    } catch (error) {
      errors.push(`${new URL(host).host}: ${String(error).slice(0, 130)}`);
    }
  }
  throw new Error(errors.join(" | "));
}

async function fetchOKXHistory(symbol, id) {
  // Public OKX market-data endpoint; no API key or trading permission required.
  const base = symbol.replace(/USDT$/, '');
  const instId = `${base}-USDT`;
  const url = `https://www.okx.com/api/v5/market/history-candles?instId=${encodeURIComponent(instId)}&bar=1Dutc&limit=100`;
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 120);
    throw new Error(`OKX history HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const payload = await response.json();
  if (payload?.code !== "0" || !Array.isArray(payload?.data)) {
    throw new Error(`OKX history response invalid: ${String(payload?.msg || payload?.code || "unknown")}`);
  }
  const prices = payload.data.map(row => [Number(row[0]), Number(row[4])])
    .filter(point => Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[1] > 0)
    .sort((a, b) => a[0] - b[0]);
  if (prices.length < 15) throw new Error(`تعداد نقاط تاریخچه OKX کافی نیست: ${prices.length}`);
  return { prices, source: "OKX daily historical candles", symbol: base };
}

async function fetchCoinPaprikaHistory(id) {
  // Free CoinPaprika daily price history supports up to one year.
  const start = new Date(Date.now() - 65 * 24 * 60 * 60 * 1000)
    .toISOString().slice(0, 10);
  const url = `${API}/tickers/${encodeURIComponent(id)}/historical?start=${start}&interval=1d`;
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 120);
    throw new Error(`CoinPaprika history HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("ساختار تاریخچه CoinPaprika معتبر نیست.");
  const prices = rows.map(row => [
    Date.parse(row.timestamp),
    Number(row.price)
  ]).filter(point => Number.isFinite(point[0]) && Number.isFinite(point[1]) && point[1] > 0);
  if (prices.length < 15) {
    throw new Error(`تعداد نقاط تاریخچه CoinPaprika کافی نیست: ${prices.length}`);
  }
  return { prices, source: "CoinPaprika daily historical prices", symbol: id.split("-")[0].toUpperCase() };
}

async function getHistory(request, id) {
  const symbol = symbolFromCoinId(id);
  if (!symbol) {
    return json({
      ok: false,
      error: "برای این دارایی جفت معاملاتی USDT در این مسیر قابل تشخیص نیست.",
      coin_id: id
    }, 404);
  }

  const path = `/history-multi/${symbol}`;
  const state = await readCache(request, path, "history");
  if (state.response) return state.response;

  let binanceError = null;
  try {
    const data = await fetchBinanceKlines(symbol);
    await saveCache(state.key, data);
    return json(data, 200, {
      "x-nova-cache": "MISS",
      "x-nova-age": "0",
      "x-nova-source": "Binance"
    });
  } catch (error) {
    binanceError = String(error).slice(0, 220);
  }

  let okxError = null;
  try {
    const data = await fetchOKXHistory(symbol, id);
    await saveCache(state.key, data);
    return json(data, 200, {
      "x-nova-cache": "MISS",
      "x-nova-age": "0",
      "x-nova-source": "OKX",
      "x-nova-primary-error": binanceError
    });
  } catch (error) {
    okxError = String(error).slice(0, 180);
  }

  try {
    const data = await fetchCoinPaprikaHistory(id);
    await saveCache(state.key, data);
    return json(data, 200, {
      "x-nova-cache": "MISS",
      "x-nova-age": "0",
      "x-nova-source": "CoinPaprika",
      "x-nova-primary-error": binanceError,
      "x-nova-secondary-error": okxError
    });
  } catch (fallbackError) {
    if (state.cached && state.age <= STALE.history) {
      const headers = new Headers(state.cached.headers);
      headers.set("x-nova-cache", "STALE");
      headers.set("x-nova-age", String(state.age));
      headers.set("x-nova-upstream-error", `${binanceError} | ${okxError} | ${String(fallbackError).slice(0, 120)}`);
      return new Response(state.cached.body, { status: 200, headers });
    }
    return json({
      ok: false,
      error: "تاریخچه از Binance، OKX و CoinPaprika دریافت نشد.",
      coin_id: id,
      symbol,
      detail: `Binance: ${binanceError} | OKX: ${okxError} | CoinPaprika: ${String(fallbackError).slice(0, 180)}`,
      source: "Binance + OKX + CoinPaprika"
    }, 503, { "retry-after": "60" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "GET") {
      return json({ ok: false, error: "Method not allowed" }, 405, { allow: "GET, OPTIONS" });
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "4.4.4-okx-history-fallback",
        data_source: "CoinPaprika market overview + Binance, OKX, and CoinPaprika daily-history fallback",
        routes: ["/api/global", "/api/markets", "/api/history/{coin-id}"],
        cache: "edge cache with stale fallback",
        ai_binding_available: Boolean(env.AI),
        trading_enabled: false,
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/global") {
      return getCoinPaprika(request, "/global", `${API}/global`, "global", globalShape);
    }
    if (url.pathname === "/api/markets" || url.pathname === "/api/market") {
      return getCoinPaprika(request, "/markets", `${API}/tickers`, "markets", marketShape);
    }
    if (url.pathname.startsWith("/api/history/")) {
      let id;
      try {
        id = decodeURIComponent(url.pathname.slice("/api/history/".length));
      } catch {
        return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400);
      }
      if (!/^[a-z0-9-]{1,80}$/i.test(id)) {
        return json({ ok: false, error: "شناسه رمزارز نامعتبر است." }, 400);
      }
      return getHistory(request, id);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ ok: false, error: "API route not found" }, 404);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Static asset binding ASSETS is not configured.", { status: 500 });
  }
};

