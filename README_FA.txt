NOVA AI NEXUS — نسخه ساده بدون KV

این بسته شامل worker.js، wrangler.jsonc و public/index.html است.
در این نسخه هیچ KV Namespace لازم نیست.
هر ساعت، ۱۰۰ ارز برتر CoinGecko بررسی می‌شوند و در صورت تغییر ۲۴ساعته ±۸٪ یا بیشتر، هشدار تلگرام ارسال می‌شود.
جلوگیری از تکرار با حافظه موقت همان اجرای Worker انجام می‌شود؛ با راه‌اندازی مجدد Worker یا جابه‌جایی بین نمونه‌ها ممکن است هشدار تکرار شود.

برای فعال شدن هشدار تلگرام، در تنظیمات Worker دو Secret بسازید:
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID

Workers AI باید با Binding به نام AI فعال باشد.
این ZIP هنوز روی حساب Cloudflare کاربر Deploy یا زنده آزمایش نشده است.
توکن تلگرام را هرگز داخل GitHub یا ZIP قرار ندهید.
