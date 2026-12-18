# orbit-relay v2

رله‌ی سبک برای Railway: فقط ترافیک WebSocket روی مسیر مشخص را به پنل روی Render می‌فرستد.
هر مسیر دیگری صفحه‌ی طعمه‌ی nginx می‌بیند. بدون وابستگی (فقط Node).

## دیپلوی
1. پوشه را در یک ریپو بگذارید و روی Railway دیپلوی کنید.
2. متغیرها را تنظیم کنید:
   - `TARGET` = دامنه‌ی Render بدون https، مثل `my-app.onrender.com`
   - `ALLOWED_PATHS` = path لینک vless، مثل `/my-ws-path` (چند مسیر با کاما جدا شود)
3. در Settings ← Networking یک دامنه (Generate Domain) بسازید.

## لینک کلاینت
UUID و path همان بماند، فقط دامنه را به دامنه‌ی Railway عوض کنید:

    vless://UUID@RAILWAY_DOMAIN:443?path=PATH&security=tls&alpn=http%2F1.1&encryption=none&host=RAILWAY_DOMAIN&fp=chrome&type=ws&sni=RAILWAY_DOMAIN#name

## متغیرها
| متغیر | توضیح |
|---|---|
| `TARGET` | اجباری، دامنه‌ی Render |
| `ALLOWED_PATHS` | اجباری، مسیرهای مجاز (یا `ALLOW_ALL=1` برای فوروارد همه‌چیز) |
| `TARGET_SCHEME` | پیش‌فرض `https` |
| `TARGET_PORT` | پیش‌فرض ۴۴۳ |
| `KEEPALIVE_MIN` | هر چند دقیقه Render پینگ شود تا نخوابد (پیش‌فرض ۱۰، صفر = خاموش) |
| `MAX_CONNS` | سقف اتصال هم‌زمان WS (پیش‌فرض ۲۰۰۰) |

## چه چیزی بهتر شده
- فقط مسیر مجاز و درخواست WebSocket واقعی عبور می‌کند. بقیه (از جمله پنل) صفحه‌ی طعمه یا ۴۰۴ می‌گیرند.
- مسیر `/` سالم و بی‌نشان است و health check هم همان را می‌زند (`/relay-health` حذف شد).
- هدرهای `x-railway-*`، `cf-*` و `x-real-ip` به Render نمی‌رسند. هدرهای hop-by-hop پاک می‌شوند.
- هیچ IP یا مسیری لاگ نمی‌شود.
- timeout اتصال ۱۵ ثانیه، بدون محدودیت بیکاری روی WS، `requestTimeout` برداشته شد (مناسب xhttp).
- TCP keepalive روی هر دو سمت، رفع نشتی سوکت، خاموشی تمیز، و پینگ دوره‌ای برای بیدار نگه‌داشتن Render.

## محدودیت‌ها
- Railway و Render هر دو TLS را خاتمه می‌دهند و از نظر فنی جریان VLESS را می‌بینند. محتوای داخلی (مثلاً HTTPS) همچنان رمزگذاری‌شده است.
- ISP دامنه‌ی Railway/SNI و حجم و الگوی ترافیک را می‌بیند. اگر آن دامنه مسدود شود، رله کار نمی‌کند.
- شرایط استفاده‌ی Railway و Render را درباره‌ی پروکسی چک کنید.
