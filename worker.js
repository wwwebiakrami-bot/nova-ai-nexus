const MODEL = "@cf/meta/llama-3.1-8b-instruct";
const MARKET_LIMIT = 100;
const ALERT_THRESHOLD = 8; // درصد تغییر قیمت در ۲۴ ساعت
// حافظه موقت در همان اجرای Worker؛ با راه‌اندازی مجدد ممکن است پاک شود.
const recentAlerts = new Map();
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

const AGENTS = [
  { id: "technical", name: "تحلیل‌گر تکنیکال", prompt: "فقط از داده‌های بازار ارائه‌شده استفاده کن. تغییر ۲۴ساعته، حجم و ارزش بازار را تحلیل کن. این داده‌ها جای نمودار و اندیکاتورهای تایم‌فریم را نمی‌گیرند؛ محدودیت را بگو." },
  { id: "fundamental", name: "تحلیل‌گر بنیادی", prompt: "از نام، نماد، ارزش بازار و حجم فقط برداشت محدود بنیادی ارائه کن. توکنومیک، تیم و کاربرد پروژه در داده حاضر نیست؛ درباره آن‌ها ادعا نکن." },
  { id: "whales", name: "ردیاب نهنگ‌ها", prompt: "داده کیف‌پول‌های بزرگ یا تراکنش‌های نهنگ در ورودی وجود ندارد. صریحاً اعلام کن امکان نتیجه‌گیری درباره نهنگ‌ها نیست و هیچ فعالیتی جعل نکن." },
  { id: "news", name: "تحلیل‌گر اخبار", prompt: "خبر یا فید خبری در ورودی وجود ندارد. صریحاً اعلام کن تحلیل خبری زنده ممکن نیست و هیچ خبری نساز." },
  { id: "onchain", name: "تحلیل‌گر آنچین", prompt: "داده آنچین در ورودی وجود ندارد. صریحاً اعلام کن امکان تحلیل جریان صرافی، آدرس‌ها یا فعالیت شبکه نیست." },
  { id: "opportunity", name: "شکارچی فرصت", prompt: "فقط دارایی‌هایی را برای بررسی بیشتر برجسته کن که داده بازار فعلی نشانه‌ای برای آن می‌دهد. رشد آینده یا سود را قطعی پیش‌بینی نکن." },
  { id: "risk", name: "مدیر ریسک", prompt: "ریسک نوسان، نقدشوندگی و محدودیت داده را توضیح بده. از داده‌های موجود فراتر نرو و هیچ توصیه قطعی خرید/فروش نده." }
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors() });

      try {
        if (url.pathname === "/api/health" && request.method === "GET") {
          return json({
            ok: true,
            service: "NOVA AI NEXUS",
            ai_ready: !!env.AI,
            assets_ready: !!env.ASSETS,
            alert_storage_ready: false,
            alert_deduplication: "حافظه موقت؛ با راه‌اندازی مجدد ممکن است هشدار تکرار شود",
            market_limit: MARKET_LIMIT,
            alert_threshold_percent: ALERT_THRESHOLD,
            telegram_ready: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
            agents: AGENTS.map(agent => agent.id).concat("coordinator"),
            model: MODEL
          });
        }

        if (url.pathname === "/api/market" && request.method === "GET") {
          const data = await getMarket();
          return json({
            ok: true,
            source: "CoinGecko public market data",
            requested_coins: MARKET_LIMIT,
            returned_coins: data.length,
            fetched_at: new Date().toISOString(),
            data
          });
        }

        if (url.pathname === "/api/analyze" && request.method === "POST") {
          if (!env.AI) return json({ ok: false, error: "اتصال Workers AI با نام AI در این Worker تنظیم نشده است." }, 503);

          let body;
          try {
            body = await request.json();
          } catch {
            return json({ ok: false, error: "درخواست JSON معتبر نیست." }, 400);
          }

          const mission = String(body.mission || "").trim().slice(0, 2000);
          if (!mission) return json({ ok: false, error: "متن مأموریت خالی است." }, 400);

          const market = await getMarket();
          const context = JSON.stringify(market);
          const results = await Promise.all(AGENTS.map(async agent => {
            try {
              const result = await ask(env.AI, agent.prompt, `مأموریت: ${mission}\nداده بازار (JSON): ${context}`);
              const limited = ["whales", "news", "onchain"].includes(agent.id);
              return {
                ...agent,
                status: limited ? "limited" : "ok",
                note: limited ? "منبع زنده متصل نیست" : "تحلیل بر پایه داده عمومی بازار",
                result
              };
            } catch (error) {
              return { ...agent, status: "error", note: String(error.message || error), result: "این عامل اجرا نشد." };
            }
          }));

          const synthesis = await ask(
            env.AI,
            "تو مغز مرکزی NOVA هستی. گزارش‌های هفت عامل را ترکیب کن، تناقض‌ها و محدودیت‌ها را ذکر کن، هیچ داده‌ای جعل نکن. خروجی فارسی با بخش‌های وضعیت بازار، نکات مهم، فرصت‌های نیازمند بررسی، ریسک‌ها و داده‌های مفقود باشد. توصیه قطعی خرید/فروش نده.",
            `مأموریت: ${mission}\nداده بازار: ${context}\nگزارش عوامل: ${JSON.stringify(results.map(item => ({ name: item.name, status: item.status, result: item.result })))}`
          );

          return json({
            ok: true,
            generated_at: new Date().toISOString(),
            source: "CoinGecko public market data + Workers AI",
            market_coins_analyzed: market.length,
            agents: results,
            coordinator: { name: "مغز مرکزی", status: "ok", result: synthesis }
          });
        }

        return json({ ok: false, error: "مسیر API پیدا نشد." }, 404);
      } catch (error) {
        return json({ ok: false, error: error.message || "خطای داخلی سرور" }, 502);
      }
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("NOVA AI NEXUS: static assets binding missing.", { status: 503 });
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env));
  }
};

async function runScheduled(env) {
  // این نسخه به KV نیاز ندارد؛ جلوگیری از تکرار فقط در حافظه موقت همین Worker است.
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.log("Alert scan skipped: Telegram token and chat ID are required.");
    return;
  }

  try {
    const market = await getMarket();
    const candidates = market
      .filter(coin => Number.isFinite(coin.price_change_percentage_24h))
      .filter(coin => Math.abs(coin.price_change_percentage_24h) >= ALERT_THRESHOLD)
      .map(coin => ({
        ...coin,
        direction: coin.price_change_percentage_24h >= 0 ? "up" : "down"
      }));

    const freshAlerts = [];
    for (const coin of candidates) {
      const key = `alert:${coin.id}:${coin.direction}`;
      const lastSent = recentAlerts.get(key) || 0;
      if (Date.now() - lastSent >= ALERT_COOLDOWN_MS) freshAlerts.push({ coin, key });
    }

    if (freshAlerts.length === 0) {
      console.log("No new market alerts.");
      return;
    }

    const lines = freshAlerts.slice(0, 12).map(({ coin }) => {
      const sign = coin.price_change_percentage_24h >= 0 ? "+" : "";
      return `${coin.name} (${coin.symbol.toUpperCase()}): ${sign}${coin.price_change_percentage_24h.toFixed(2)}% در ۲۴ ساعت`;
    });

    const message = [
      "🚨 هشدار مهم بازار — NOVA AI NEXUS",
      `آستانه هشدار: ±${ALERT_THRESHOLD}% در ۲۴ ساعت`,
      "",
      ...lines,
      "",
      "این هشدار فقط برای بررسی بیشتر است؛ سیگنال یا توصیه خریدوفروش نیست.",
      "منابع زنده خبر، نهنگ و آنچین هنوز متصل نشده‌اند."
    ].join("\n");

    const telegramResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: message.slice(0, 3900),
        disable_web_page_preview: true
      })
    });

    const telegramResult = await telegramResponse.json();
    if (!telegramResponse.ok || !telegramResult.ok) {
      throw new Error(`ارسال تلگرام ناموفق بود: ${telegramResult.description || telegramResponse.status}`);
    }

    // فقط پس از تأیید موفقیت تلگرام، هشدارها در حافظه موقت ثبت می‌شوند.
    for (const { key } of freshAlerts.slice(0, 12)) recentAlerts.set(key, Date.now());
    // پاک‌سازی موارد قدیمی از حافظه
    for (const [key, timestamp] of recentAlerts) {
      if (Date.now() - timestamp > ALERT_COOLDOWN_MS) recentAlerts.delete(key);
    }
  } catch (error) {
    console.error("scheduled alert scan failed", error);
  }
}

async function getMarket() {
  const endpoint = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${MARKET_LIMIT}&page=1&sparkline=false`;
  const response = await fetch(endpoint, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`منبع بازار پاسخ ${response.status} داد؛ ممکن است محدودیت درخواست باشد.`);
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error("ساختار داده بازار نامعتبر است.");

  return data.map(coin => ({
    id: coin.id,
    name: coin.name,
    symbol: coin.symbol,
    current_price: coin.current_price,
    market_cap: coin.market_cap,
    total_volume: coin.total_volume,
    price_change_percentage_24h: coin.price_change_percentage_24h
  }));
}

async function ask(ai, system, user) {
  const output = await ai.run(MODEL, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: user }
    ],
    max_tokens: 700
  });
  const response = output?.response ?? output?.result?.response ?? "";
  if (!response) throw new Error("مدل پاسخ متنی نداد؛ مدل یا دسترسی Workers AI را بررسی کنید.");
  return response;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors(), "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function cors() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type"
  };
}
