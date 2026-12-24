NOVA AI NEXUS — نسخه 4.7
اصلاح تاریخچه، نگاشت جفت معاملاتی و کش ماندگار

این بسته برای ارتقای همان پروژه nova-ai-nexus است؛ سایت یا Worker جدیدی نمی‌سازد.

محتویات بسته:
- index.html: داشبورد چندبازه‌ای؛ بدون پنل یا اتصال DeepSeek
- worker.js: API بازار، نگاشت دقیق بازار از CoinPaprika Markets و دریافت کندل از Binance/OKX/Coinbase
- wrangler.jsonc: تنظیمات پروژه فعلی به‌همراه ساخت خودکار KV با نام binding برابر HISTORY_KV
- TEST_REPORT_FA.txt: نتیجه آزمون‌های محلی

قبل از شروع:
1) فعلاً سایت قبلی را حذف نکن.
2) اگر امکان دارد از index.html و worker.js فعلی یک نسخه پشتیبان نگه دار.

جایگزینی در همان مخزن GitHub:
1) وارد مخزن nova-ai-nexus شو.
2) فایل index.html را باز کن و محتوای آن را با index.html این بسته جایگزین کن؛ Commit changes.
3) همین کار را برای worker.js انجام بده.
4) فایل wrangler.jsonc را هم با فایل همین بسته جایگزین کن؛ این فایل تنظیمات قبلی ASSETS را حفظ کرده و binding تاریخچه را اضافه می‌کند.
5) صبر کن تا Cloudflare آخرین Deployment را کامل کند.

KV:
- در wrangler.jsonc یک KV binding با نام HISTORY_KV تعریف شده است.
- پیکربندی جدید از قابلیت Auto-provisioning در Wrangler استفاده می‌کند؛ در Deploy سازگار، Cloudflare فضای KV را ایجاد و به Worker متصل می‌کند.
- بعد از Deploy، مسیر /api/health را باز کن. مقدار kv_bound باید true باشد.
- اگر kv_bound برابر false بود، در Cloudflare برای Worker با نام nova-ai-nexus یک KV namespace بساز و آن را با نام دقیق HISTORY_KV متصل کن؛ سپس Deploy را دوباره اجرا کن.

آزمون پس از انتشار:
این مسیرها را جداگانه در مرورگر باز کن:
https://nova-ai-nexus.www-ebi-akrami.workers.dev/api/health
https://nova-ai-nexus.www-ebi-akrami.workers.dev/api/history/btc-bitcoin?interval=1h&symbol=BTC
https://nova-ai-nexus.www-ebi-akrami.workers.dev/api/history/btc-bitcoin?interval=1d&symbol=BTC
https://nova-ai-nexus.www-ebi-akrami.workers.dev/api/history/btc-bitcoin?interval=1w&symbol=BTC

در پاسخ موفق باید prices، source، symbol، interval و count دیده شود. در بار دوم، اگر کش تازه باشد، cache باید HIT شود. اگر منبع زنده قطع شود و تاریخچه معتبر ذخیره شده باشد، پاسخ با cache=STALE و warning برمی‌گردد؛ داده ساختگی ساخته نمی‌شود.

اصلاحات فنی:
- به‌جای حدس‌زدن نماد از ابتدای CoinPaprika ID، جفت بازار همان coin_id از endpoint بازارهای CoinPaprika خوانده می‌شود.
- جفت انتخاب‌شده با فهرست نمادهای فعال Binance، ابزارهای فعال OKX یا محصولات آنلاین Coinbase تطبیق داده می‌شود.
- Binance با startTime/endTime و صفحه‌بندی؛ OKX با صفحه‌بندی after؛ بازه‌ها: 168 کندل ساعتی، 180 کندل روزانه و 110 کندل هفتگی.
- کش تاریخچه و نگاشت بازار در HISTORY_KV نگهداری می‌شود؛ اگر KV هنوز متصل نباشد، Edge Cache موقت fallback است.
- گزارش API علت شکست هر منبع را در providers_error برمی‌گرداند.

محدودیت مهم:
- تست‌های داخل بسته با پاسخ‌های شبیه‌سازی‌شده و کنترل‌شده انجام شده‌اند؛ دسترسی واقعی APIها از شبکه/حساب Cloudflare شما و Deploy زنده از اینجا قابل تأیید نیست.
- در صورت نبود جفت Spot برای همان شناسه CoinPaprika، تاریخچه ارائه نمی‌شود تا تاریخچه دارایی اشتباه نمایش داده نشود.
- این نسخه فقط تحلیل و نمایش داده انجام می‌دهد؛ به کیف پول یا حساب صرافی وصل نمی‌شود و سفارش معامله ارسال نمی‌کند.
