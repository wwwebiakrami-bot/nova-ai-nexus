const API = "https://api.coinpaprika.com/v1";

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type"
};

const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...cors
    }
  });

async function api(path, ttl = 300) {
  const response = await fetch(API + path, {
    headers: { accept: "application/json" },
    cf: { cacheTtl: ttl, cacheEverything: true }
  });

  const text = await response.text();

  if (!response.ok) {
    throw new Error(
      "CoinPaprika HTTP " + response.status + ": " + text.slice(0, 160)
    );
  }

  return JSON.parse(text);
}

const numberOrNull = value => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

function formatCoin(c) {
  const q = c.quotes?.USD || {};
  const id = String(c.id || "");

  return {
    id,
    symbol: c.symbol || "",
    name: c.name || "",
    image: id
      ? `https://static.coinpaprika.com/coin/${id}/logo.png`
      : "",
    current_price: numberOrNull(q.price),
    market_cap: numberOrNull(q.market_cap),
    market_cap_rank: numberOrNull(c.rank),
    total_volume: numberOrNull(q.volume_24h),
    price_change_percentage_1h_in_currency: null,
    price_change_percentage_24h: numberOrNull(q.percent_change_24h),
    price_change_percentage_7d_in_currency: numberOrNull(q.percent_change_7d),
    circulating_supply: numberOrNull(c.circulating_supply),
    max_supply: numberOrNull(c.max_supply),
    ath: numberOrNull(q.ath_price)
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    if (request.method !== "GET") {
      return reply({
        ok: false,
        error: "Method not allowed"
      }, 405);
    }

    if (url.pathname === "/api/health") {
      return reply({
        ok: true,
        service: "NOVA AI NEXUS",
        version: "3.1-paprika",
        source: "CoinPaprika",
        ai_binding_available: Boolean(env.AI),
        timestamp: new Date().toISOString()
      });
    }

    try {
      if (
        url.pathname === "/api/markets" ||
        url.pathname === "/api/market"
      ) {
        const list = await api("/tickers", 300);

        const data = list
          .filter(c => c && c.quotes?.USD && c.rank != null)
          .sort((a, b) => a.rank - b.rank)
          .slice(0, 100)
          .map(formatCoin);

        return reply({
          data,
          source: "CoinPaprika",
          count: data.length
        });
      }

      if (url.pathname === "/api/global") {
        const g = await api("/global", 300);

        return reply({
          data: {
            total_market_cap: {
              usd: numberOrNull(g.market_cap_usd ?? g.market_cap)
            },
            total_volume: {
              usd: numberOrNull(g.volume_24h_usd ?? g.volume_24h)
            },
            market_cap_percentage: {
              btc: numberOrNull(
                g.bitcoin_dominance_percentage ?? g.bitcoin_dominance
              )
            },
            market_cap_change_percentage_24h_usd:
              numberOrNull(g.market_cap_change_24h)
          },
          source: "CoinPaprika"
        });
      }

      if (url.pathname.startsWith("/api/history/")) {
        const id = decodeURIComponent(
          url.pathname.slice("/api/history/".length)
        );

        if (!/^[a-z0-9-]{1,90}$/i.test(id)) {
          return reply({
            ok: false,
            error: "شناسه رمزارز نامعتبر است."
          }, 400);
        }

        const end = new Date();
        const start = new Date(Date.now() - 7 * 86400000);

        const date = d => d.toISOString().slice(0, 10);

        const query = new URLSearchParams({
          start: date(start),
          end: date(end),
          interval: "24h"
        });

        const history = await api(
          `/tickers/${encodeURIComponent(id)}/historical?${query}`,
          3600
        );

        const prices = Array.isArray(history)
          ? history
              .filter(x => numberOrNull(x.price) !== null)
              .map(x => [
                Date.parse(x.timestamp),
                numberOrNull(x.price)
              ])
          : [];

        return reply({
          prices,
          source: "CoinPaprika",
          interval: "24h"
        });
      }

      if (url.pathname.startsWith("/api/")) {
        return reply({
          ok: false,
          error: "API route not found"
        }, 404);
      }

      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return new Response(
        "Static asset binding ASSETS is not configured.",
        { status: 500 }
      );

    } catch (error) {
      return reply({
        ok: false,
        source: "CoinPaprika",
        error: String(error.message || error),
        timestamp: new Date().toISOString()
      }, 502);
    }
  }
};
