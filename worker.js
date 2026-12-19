const COINS_URL =
  "https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=20&page=1&sparkline=false&price_change_percentage=24h";

async function getMarket() {
  const response = await fetch(COINS_URL, {
    headers: { accept: "application/json" }
  });
  if (!response.ok) {
    throw new Error(`CoinGecko returned HTTP ${response.status}`);
  }
  return await response.json();
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });
}

async function analyzeWithAI(env, mission, market) {
  if (!env.AI) {
    return {
      result: "اتصال هوش مصنوعی Cloudflare فعال نیست. در تنظیمات Worker، AI binding را بررسی کن.",
      model: "not-connected"
    };
  }

  const compact = market.slice(0, 12).map(c => ({
    name: c.name,
    symbol: c.symbol,
    price_usd: c.current_price,
    change_24h_percent: c.price_change_percentage_24h,
    market_cap: c.market_cap,
    volume_24h: c.total_volume
  }));

  const prompt = [
    "You are a cautious cryptocurrency market research assistant.",
    "Analyze only the supplied market snapshot. Do not claim access to live news, whale flows, on-chain data, or order books.",
    "Respond in Persian. Clearly separate observed data, interpretation, risks, and unknowns.",
    "Do not give guaranteed predictions or personalized financial advice. Do not execute trades.",
    `User research request: ${mission}`,
    `Market snapshot JSON: ${JSON.stringify(compact)}`
  ].join("\n\n");

  const result = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", {
    messages: [
      { role: "system", content: "You are a careful cryptocurrency research analyst." },
      { role: "user", content: prompt }
    ],
    max_tokens: 900
  });

  return {
    result: result?.response || result?.output_text || JSON.stringify(result),
    model: "@cf/meta/llama-3.1-8b-instruct"
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET,POST,OPTIONS",
          "access-control-allow-headers": "content-type"
        }
      });
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "NOVA AI NEXUS",
        market_source: "CoinGecko",
        ai_available: Boolean(env.AI),
        timestamp: new Date().toISOString()
      });
    }

    if (url.pathname === "/api/market") {
      try {
        const data = await getMarket();
        return json({ ok: true, data, source: "CoinGecko" });
      } catch (error) {
        return json({ ok: false, error: error.message, data: [] }, 502);
      }
    }

    if (url.pathname === "/api/analyze" && request.method === "POST") {
      try {
        const body = await request.json();
        const mission = String(body?.mission || "").trim().slice(0, 1200);
        if (!mission) return json({ ok: false, error: "درخواست تحلیل خالی است." }, 400);

        const market = await getMarket();
        const ai = await analyzeWithAI(env, mission, market);

        const agents = [
          {
            name: "تحلیل بازار",
            status: "انجام شد",
            result: "بررسی قیمت، ارزش بازار و تغییرات ۲۴ ساعته از داده‌های CoinGecko."
          },
          {
            name: "مدیریت ریسک",
            status: "انجام شد",
            result: "ریسک نوسان و محدودیت داده‌ها در گزارش لحاظ شد."
          },
          {
            name: "اخبار و آن‌چین",
            status: "غیرفعال",
            result: "در این نسخه به منبع مستقل اخبار، داده‌های آن‌چین یا جریان نهنگ‌ها متصل نیست."
          }
        ];

        return json({
          ok: true,
          coordinator: { result: ai.result, model: ai.model },
          agents,
          disclaimer: "این گزارش پژوهشی است، تضمین سود نیست و سفارش معاملاتی اجرا نمی‌کند."
        });
      } catch (error) {
        return json({ ok: false, error: error.message }, 502);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ ok: false, error: "API route not found" }, 404);
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("NOVA AI NEXUS assets binding is missing.", { status: 500 });
  }
};
