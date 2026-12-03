# OpenHarnex — ممیزی کد و طرح اصلاح جراحی (بدون اعمال تغییر)

**تاریخ:** 2026-12-02 · **برنچ:** `arena/820ffd15-openharnex` (پایه: `9841ae9`)
**دامنه:** تنها بخش‌هایی که در اسپک آمده‌اند بررسی شد: Supabase schema/migrations، `functions/api/**`، `src/lib/{ownerData,authService,cloudDb,accountSync,serverChat,streamSanitizer}.ts`، `src/stores/*`، `src/db/*` و تست‌های مرتبط.
**وضعیت فعلی دروازه‌ها (اندازه‌گیری‌شده):**

| بررسی | نتیجه |
|---|---|
| `npm ci` | ✅ بدون خطا (483 پکیج) |
| `npm test` | ✅ **73 فایل / 640 تست پاس** (سلامت فعلی را نمی‌شکنیم) |
| `npm run build` | ✅ `tsc -b` + Vite بدون خطا |

> نتیجه کلی: کد پایه **قوی** است (روتر failover، rotation کلید، ledger اتمیک و رزرو، SSRF guard، pricing، sanitize نشتی). بیشتر ادعاهای اسپک **قبلاً حل شده‌اند**؛ فقط ۷ مورد واقعی + ۵ اختلاف بین اسپک و واقعیت کد باقی است.

---

## ۱. باگ/شکاف واقعی — اولویت بالا

### H1. `MASTER_CLOUD_SCHEMA.sql` با بقیه‌ی schema ناسازگار است (C3 قدیمی، از 0013 برگشته)
- `supabase/MASTER_CLOUD_SCHEMA.sql:24,32,329,335` → `credits ... DEFAULT 100`
- `supabase/MASTER_CLOUD_SCHEMA.sql:357-358` → `INSERT INTO user_credits (balance) VALUES ($1, 100) ON CONFLICT DO NOTHING` (بدون ledger)
- `supabase/MASTER_CLOUD_SCHEMA.sql:265-309` → `settle_completed_stream_credit` که مستقیم روی `profiles.credits` می‌نویسد و با `user_credits` desync می‌شود؛ 0013 آن را عملاً بازنشسته می‌کند (`0013:182-191`).
- `MASTER` فقط ۸ جدول از ۲۲ جدولی که کد استفاده می‌کند را می‌سازد؛ **بدون** `user_credits`، `credit_ledger`، `credit_reservations`، `app_settings`، `providers`، `provider_keys`، `catalog_models`، `user_models`، `usage_events`، `user_sync_records`، `admin_audit_logs`، `user_tokens` — یعنی «single source of truth» نیست (کامنت خودش در خط ۷-۱۱ هم همین را می‌گوید).
- **اثر**: اگر کسی فقط MASTER را روی پروژه‌ی تازه اجرا کند، `handle_new_user` پروفایل با 100 کردیت می‌سازد و گرنت ledger-backed (۵ کردیت) گم می‌شود؛ همچنین RPCهای `ensure_user_credits` موجود نیست.
- **ریسک واقعی برای دیتابیس‌تازه**: بالا. برای دیتابیس موجود (0012+0013 اعمال شده): صفر.

### H2. `hydrateUserData` بر پایه‌ی فایل‌های فیک و API ناموجود بنا شده (accountSync جدیدتر است)
- `src/lib/authService.ts:14,404-477` فقط `db.chats` و `db.versions` را از کلود پر می‌کند و `db.providers`، `db.models`، `db.folders`، `db.attachments`، `db.secrets` را **هرگز** hydrate نمی‌کند.
- `src/lib/authService.ts:414-421` داخل `hydrateUserData` یک `startAccountSync()` صدا می‌زند، در حالی که `src/App.tsx:163-166` همین کار را می‌کند؛ `startAccountSync` ایدمپوتنت است (`accountSync.ts:1019-1021`) پس **race بین دو مسیر** است، ولی حالا کد مسیر صحیح را دارد (`accountSync.ts:1120-1210` کلیدهای BYOK را از vault سرور می‌کشد و `bindOwner` صف حساب قبلی را دور می‌ریزد — `accountSync.ts:288-303`).
- **اثر**: مسیر واقعی بازیابی (accountSync) کار می‌کند؛ `hydrateUserData` کد مرده‌ی نیمه‌کاره است و هر باگ آینده باید در دو جا تعمیر شود. ریسک: متوسط (نگهداری، نه داده‌ی از دست رفته).

### H3. `validateChatRequest` هنوز `customProvider.apiKey` را inline در بدنه‌ی `/api/chat` قبول می‌کند
- `functions/api/_lib/serverChat.ts:219-249` (`validateInlineProvider`) و `1174-1198` (Path 1).
- این مسیر در تست‌ها هم pin شده (`tests/serverChat.test.ts:101-129, 518`) و کلاینت زنده از آن استفاده نمی‌کند (`src/lib/serverChat.ts:168-177` فقط `model/messages/params` می‌فرستد).
- **اثر**: کلید خام کاربر در بدنه‌ی درخواستی که (در حالت site model) از `resolveAuth` عبور می‌کند قرار می‌گیرد؛ برای BYOK باید فقط `userProviderId/userModelId` استفاده شود (`serverChat.ts:1204-1246` که decrypt سمت سرور است).
- **حکم**: ریسک امنیتی متوسط (بی‌فایده اما باز). حذفش **breaking test change** دارد.

### H4. کلیدهای BYOK در `extra_headers` قابل exfiltrate به دامنه‌ی ادمین هستند (ادمین داخلی = trusted، ولی سخت‌گیری ارزان است)
- `functions/api/_lib/providerInspector.ts:524-527` هدرها را فقط از `authHeadersFor` می‌سازد و **`extraHeaders` را اعمال نمی‌کند**؛ اما `functions/api/_lib/urlGuard.ts:289-291` در `safeFetch` فقط redirect را manual می‌کند.
- `functions/api/_lib/upstream.ts:107-126` در `headerValue` هدرهای `extra_headers` را **قبل** از Auth می‌ریزد و Auth را **بعد** می‌نویسد؛ یعنی `extraHeaders` نمی‌تواند `authorization` را بازنویسی کند ✅. اما `adminHandlers.ts:495-497` هر `extraHeaders` دلخواه را از UI می‌پذیرد و در verify (`adminHandlers.ts:526-535`) همراه کلید خام به همان host می‌فرستد.
- **اثر**: با دسترسی ادمین (که خودش کلید را دارد) exploit معنی ندارد؛ اما یک ادمین فریب‌خورده می‌تواند هدر `X-Api-Key-Capture` را به دامنه‌ی مهاجم بفرستد. hardening کم‌هزینه: block-list هدرهای حساس (`authorization`, `x-api-key`, `api-key`, `x-goog-api-key`, `cookie`, `proxy-authorization`, `host`) در sanitizer.
- **حکم**: ریسک پایین-متوسط.

### H5. بکاپ کامل `localStorage` هنگام خروج: کلیدهای چت/پروژه‌ی حساب A از بین می‌رود (داده‌ی سمت سرور سالم است)
- `src/lib/authService.ts:334-345` → `window.localStorage.clear()` و `sessionStorage.clear()`.
- `src/lib/ownerData.ts:45-50` فقط ۴ کلید owner را هدف می‌گیرد، ولی خروج کامل همه‌چیز را پاک می‌کند (از جمله `openharnex.studio.lastProject` و clipboard) ✅ از نظر حریم خصوصی درست است.
- **خطر باقی‌مانده**: اگر `wipeVerified` درست نشود، دیتابیس IndexedDB حذف می‌شود (`authService.ts:309-318`) و اگر کاربر آفلاین باشد، بکاپ سرور هم pull نمی‌شود → **از دست رفتن محلی**. موقتاً قابل قبول است (داده در کلود است) ولی باید در UI پیام «در حال همگام‌سازی» داشته باشیم.
- **حکم**: ریسک پایین.

### H6. verifyProvider ادمین: بدون rate-limit اختصاصی و بدون cap روی تعداد probe
- `functions/api/_lib/adminHandlers.ts:521-542` برای هر verify حداکثر ۵ کلید × probe (۷ ثانیه timeout هر یک) = تا ۳۵ ثانیه CPU/شبکه. مسیر ادمین rate-limit ندارد (`adminHandlers.ts:1437-1459` فقط origin + gate).
- **اثر**: یک ادمین (یا توکن دزدیده‌شده) می‌تواند با حلقه‌ی verify، هزینه‌ی Worker و سهمیه‌ی provider را بسوزاند.
- **حکم**: ریسک متوسط (abuse، نه نشت داده).

### H7. `reserve_user_credits` اورلود ۳-آرگومانی از نسخه‌ی ۰۰۰۷ باقی می‌ماند؟ بررسی شد: خیر ✅
- `0011:83` صریحاً `drop function if exists ... (uuid, numeric, numeric)` را زده و فقط نسخه‌ی ۴-آرگومانی مانده. کد هم fallback دارد (`credits.ts:424-472`). **اکشن لازم نیست** — فقط در گزارش ذکر می‌شود تا کسی دوباره «اصلاح» نکند.

---

## ۲. ادعاهای اسپک که **قبلاً پیاده شده‌اند** (دست نزنیم)

| ادعای اسپک | واقعیت کد | شاهد |
|---|---|---|
| RLS: کاربر نمی‌تواند `credits/role` را آپدیت کند | ✅ `revoke insert,delete`+`grant update (display_name)` و policy محدود | `0013:59-78`، `0001:36-46` |
| `is_admin` مبتنی بر `profiles.role` نه JWT user_metadata | ✅ | `0013:83-107` |
| admin password constant-time + rate-limit + توکن کوتاه‌عمر | ✅ SHA-256 + `safeEqual` + 5/15min + HMAC token 8h | `adminAuth.ts:88-131,150-171` |
| SSRF: HTTPS اجباری، IP خصوصی، redirect دستی | ✅ | `urlGuard.ts:9-135,256-336` |
| AES-GCM با IV تصادفی ۱۲ بایتی + نسخه | ✅ `v1.<iv>.<ct>` | `crypto.ts:56-74` |
| `key_hint` | ⚠️ فعلاً ۴ کاراکتر اول + `…` + ۴ کاراکتر آخر (`userProviders.ts:168-173`) — اسپک می‌گوید **فقط ۴ کاراکتر آخر**. تغییر آسان ولی تست pin دارد (`tests/userProviders.test.ts:245`) |
| ایزولاسیون دو-حساب (IndexedDB/localStorage) | ✅ marker + quarantine + wipe-pending | `ownerData.ts:35-320`، 24 تست |
| بازگردانی کلود (chats/messages/versions/BYOK) | ✅ از مسیر accountSync | `accountSync.ts:1103-1210`، `cloudDb.ts:200-226` |
| استریم: persist تدریجی + interrupt beacon | ✅ debounce ۱.۵s + sendBeacon | `stores/chats.ts:204-229,713-725`، `cloudDb.ts:358-395` |
| Token budget اسکیل‌ها | ✅ بودجه‌ی کل (14k default) و truncation | `skills/selector.ts:52-67,353-400`، `frontmatter.ts:63-102` |
| Zero identity spam / anti-greeting | ✅ قواعد continuity + sanitizer | `skills/injection.ts:33-44`، `streamSanitizer.ts:1-441` |
| CORS same-origin + ALLOWED_ORIGIN | ✅ | `security.ts:53-114` |

---

## ۳. اختلاف «واقعیت کد» با «اسم‌های داخل اسپک» (نباید کورکورانه پیاده شود)

1. **`platform_models` وجود ندارد.** جدول واقعی `public.platform_providers` (`MASTER:122`) و کاتالوگ واقعی `public.catalog_models` (`0003:43`) است. `/api/models` هم از `catalog_models` می‌خواند (`modelsHandler.ts:64-90`). → کار درست: اطمینان از این‌که مدل‌های ذخیره‌شده از پنل ادمین در `/api/models` ظاهر می‌شوند (وضعیت فعلی: بله، اگر `upstream_verified=true` و `enabled=true` و provider عمومی باشد).
2. **`max 1.5KB per mode` غلط است.** بودجه‌ی اسکیل ۱۴k توکن است و `taste-skill` تنها ۳۰KB و `impeccable` ۱۲KB است (`skills/*/SKILL.md`). کپ 1.5KB کل سیستم اسکیل را نابود می‌کند. → پیشنهاد: کپ **per-skill** (مثلاً `SKILL_MAX_TOKENS_PER_SKILL`، پیش‌فرض ۴۰۰۰ توکن) + حفظ بودجه‌ی کل.
3. **`<!-- file: path -->`** فرمت فعلی پروژه نیست؛ فرمت قرارداد فعلی ```lang filename روی fence است (`coreSystemPrompt.ts:44`). تغییر فرمت = شکستن `codefiles.ts` و استودیو. → اصرار: **فرمت موجود حفظ شود**.
4. **«Server-side context loading» از DB برای هر درخواست**: فعلاً کلاینت history را می‌فرستد (`src/lib/serverChat.ts:171`، `iterativePayload.ts:24,181`) و سرور سقف ۱۲۰ پیام/۱۶۰KB دارد (`serverChat.ts:141-145`). افزودن hydration سرور از `messages` نیاز به پارامتر `conversationId` در قرارداد `/api/chat` دارد و ریسک دوباره‌شماری context با کلاینت است. → پیشنهاد: **فاز ۲**، با feature flag و fallback کلاینت.
5. **`npm test` ~483 تست**: عدد واقعی **640** است (`73 files`). این اسپک قدیمی است؛ معیار پذیرش باید «≥ ۶۴۰ پاس + تست‌های جدید» باشد.
6. **`sessions signed` ادمین**: هست (`adminAuth.ts:106-131`) ولی TTL 8 ساعت؛ اسپک «short-lived» می‌خواهد → پیشنهاد ۲ ساعت + refresh بی‌صدا.
7. **`user_credits` هرگز از 100 پر نمی‌شود** مگر با MASTER؛ ۰۰۰۹ مسیر تعمیر دارد (`0009:17-32`) ولی فقط `p.credits > 0` را کپی می‌کند. کاربر قربانی MASTER (پروفایل با 100 و `user_credits` خالی) توسط ۰۰۰۹ یا `ensure_user_credits` سرور «۱۰۰» می‌گیرد نه ۵. → در H1 لحاظ شود (کلن/ریست نکردن، فقط repair).

---

## ۴. تداخل تست‌ها با اصلاحات پیشنهادی

این‌ها تست‌هایی هستند که با تغییرات لازم **می‌شکنند** و باید آگاهانه به‌روزرسانی شوند (نه حذف):

| تست | چرا می‌شکند |
|---|---|
| `tests/twelvePhaseArchitecture.test.ts:44` (`expect(sql).toContain("default 100")`) | با اصلاح H1 (۵ کردیت) |
| `tests/twelvePhaseArchitecture.test.ts:49` (`settle_completed_stream_credit`) | اگر این تابع از MASTER حذف/بازنشسته شود |
| `tests/serverChat.test.ts:101-129, 518` | اگر `customProvider.apiKey` حذف شود (H3) |
| `tests/userProviders.test.ts:39,245` | اگر `keyHint` فقط ۴ آخر شود |
| `DEPLOYMENT_AND_CHANGES.txt:41`، `docs/SETUP.fa.md` | متن «MASTER کافی نیست» |

---

## ۵. طرح اصلاح جراحی (پس از تأیید شما؛ هر مرحله تست‌محور)

### مرحله A — دیتابیس: هم‌ترازی MASTER (فقط ترمیمی، بدون DROP)
- فایل جدید **`supabase/migrations/0014_schema_reconciliation.sql`** (idempotent، additive):
  - `alter table public.profiles alter column credits set default 5.00` (بدون تغییر مقدار کاربران موجود).
  - `handle_new_user` بازنویسی با `app_settings.default_signup_credits` + `ensure_user_credits` + fill `display_name/full_name/avatar_url` (کپی امن از 0013).
  - تضمین `ensure_user_credits` و RPCهای رزرو (guard با `to_regprocedure`).
  - **repair** برای حساب‌هایی که در `user_credits` ردیف ندارند: فقط ردیف می‌سازد و گرنت ۵ ثبت می‌کند (بدون کم/زیاد کردن موجودی).
- در `MASTER_CLOUD_SCHEMA.sql`: تنها **کامنت و مقدار پیش‌فرض** عوض می‌شود (`DEFAULT 100` → `DEFAULT 5.00`, `INSERT ... 100` → حذف و ارجاع به 0013/0014). بدون حذف جدول/ستون. تست `twelvePhaseArchitecture` به‌روزرسانی می‌شود.
- Go/no-go: `npm test` همچنان سبز + یک تست جدید SQL-string که «MASTER هیچ‌جا `default 100` و `VALUES ($1, 100)` ندارد و §5 RLS را revoke می‌کند».

### مرحله B — `/api/session` تضمین‌شده
- در `auth.ts:resolveAuth` مسیر «پروفایل هست ولی ردیف `user_credits` نیست» الان از `ensureUserCredits` رد می‌شود ✅، فقط تست بازتولید اضافه می‌شود که اگر `rpc/ensure_user_credits` خطا داد (schema قدیمی)، fallback گرنت ۵ را بدهد (الان هم می‌دهد: `credits.ts:290-339`).
- تست: «کاربری که پروفایل دارد اما `user_credits` ندارد، در اولین `/api/session` دقیقاً ۵ می‌گیرد و بار دوم ۵ می‌ماند».

### مرحله C — یکدست‌سازی بازیابی کلود (H2)
- `hydrateUserData` را به orchestration نازک تبدیل می‌کنیم: فقط `db` را از `fetchCloudConversations` پر می‌کند و **مسیر providers/models را به `accountSync` می‌سپارد**؛ حذف import مستقیم `startAccountSync` از داخل آن (کاهش race با `App.tsx`).
- تست: دو حساب A/B با Mocks؛ A لاگین → B لاگین → لوکال خالی؛ B خارج → A لاگین → همه‌چیز برمی‌گردد (شامل provider با `key_hint` و کلید از vault).

### مرحله D — سخت‌گیری BYOK و پنل ادمین (H3/H4/H6)
- `sanitizeExtraHeaders` (سمت سرور و کلاینت) — هدرهای حساس را drop کند.
- verify: `rateLimit("admin-verify", ip, 20, 60_000)` + سقف ۳ کلید و total timeout ۱۵s.
- admin token TTL → ۲ ساعت (configurable با `ADMIN_SESSION_TTL_MS`).
- **H3 را جدا نگه می‌داریم**: اگر بخواهید، `customProvider.apiKey` را با پاسخ ۴۰۰ `byok_requires_vault` رد می‌کنیم و تست‌ها را به‌روز می‌کنیم (تغییر رفتاری).

### مرحله E — استریم/اسکیل (فقط سخت‌گیری، بدون تغییر قرارداد)
- `SKILL_MAX_TOKENS_PER_SKILL` (پیش‌فرض ۴۰۰۰) در `selector.ts` برای جلوگیری از یک اسکیل غول (taste-skill 30KB) که بقیه را گرسنه کند.
- متن `NEXT` `store_and_resume`: بررسی `interrupt beacon` برای حالت «رفرش وسط استریم» → تست که محتوای partial بعد از reload از `messages.content` می‌آید (کد فعلی دارد: `interrupted.ts:1-42`).
- هیچ تغییری در فرمت fence یا `<status>` نمی‌دهیم.

### مرحله F — دروازه‌ی نهایی
```
npm test          # ≥ 640 + تست‌های جدید
npm run build     # بدون خطای tsc/vite
npm run test:dom  # در صورت لمس کامپوننت‌ها
```
+ بررسی دستی: signup = ۵ کردیت، RLS با JWT کاربر نمی‌گذارد credits را عوض کند، admin panel بدون 403/SSRF، استریم بدون greeting/نشتی.

---

## ۶. مواردی که **پیشنهاد می‌کنم انجام نشود**
- MaSTer را به «همه‌ی ۲۲ جدول» تبدیل نکنیم؛ فقط ریدایرکت به migrations (کاهش ریسک drift).
- بازنویسی کامل `serverChat.ts` یا ledger: نه.
- حذف مستقیم `hydrateUserData`: تا وقتی کسی مصرفش می‌کند (فقط `authService` و `stores/auth.ts:488`), اورکستریشن نازک بهتر است تا حذف شتاب‌زده.
- `<!-- file: path -->`: تغییر نمی‌دهد؛ قرارداد فعلی حفظ می‌شود.

---

## ۷. اگر تأیید کنید، ترتیب اجرا این است
1. **A** (migration 0014 + MASTER defaults) → تست‌های SQL-string
2. **C** (authService orchestration) → تست دو-حساب کامل
3. **D** (extraHeaders sanitize + verify rate-limit + TTL 2h) → تست‌های امنیتی
4. **E** (per-skill cap + تست resume)
5. **F** (full gate)

هر مرحله جداگانه کامیت می‌شود روی همین برنچ، تا اگر جایی به تست قدیمی خورد بتوانیم دقیقاً برگردانیم.

---

## ۸) وضعیت اجرا (به‌روزرسانی پس از پیاده‌سازی)

همه‌ی مراحل A تا F روی همین برنچ، هر کدام در یک کامیت جدا:

| مرحله | کامیت | نتیجه |
| --- | --- | --- |
| A | `feat(db): reconcile schema and guarantee the 5-credit signup grant (0014)` | 0014 additive/idempotent + MASTER defaults 5.00 + تست SQL-string |
| B | `feat(credits): guarantee the 5-credit balance on /api/session …` | مسیر «پروفایل هست، ردیف اعتبار نیست» هم `default_signup_credits` را پاس می‌دهد؛ تست handler + تست DOM روی store واقعی |
| C | `refactor(auth): stop hydrateUserData from duplicating the account-sync engine` | یک موتور sync (App)؛ hydration فقط گفتگوی باز + refresh storeها |
| D | `fix(security): harden admin extra headers, verify rate limit and token TTL` | block-list مشترک هدرها، rate-limit ۲۰/دقیقه روی verify، TTL ادمین ۸h→۲h |
| E | `feat(skills): cap each injected skill …` + `fix(stream): persist the partial reply …` | سقف ۴۰۰۰ توکن هر اسکیل؛ beacon قطع استریم با محتوای partial |
| H5 | `fix(auth): scope the sign-out storage wipe …` | حذف `localStorage.clear()` کور؛ فقط کلیدهای خود اپ |
| H3 | `fix(byok): reject inline customProvider keys …` | ۴۰۰ `byok_requires_vault` |
| F | `test(docs): two-account isolation + cloud restore coverage …` | تست دو-حساب، مستند deployment/setup |

وضعیت دِروازه‌ها: `npm test` → **۸۱ فایل / ۶۹۱ تست** (پایه ۶۴۰)، `npm run test:dom` → ۱۷ تست،
`npm run build` → موفق.

> **تغییر رفتاری باقی‌مانده برای هماهنگی کلاینت:** اگر جایی در کلاینت `customProvider.apiKey`
> inline فرستاده می‌شود، حالا ۴۰۰ می‌گیرد و باید کاربر پرووایدر را در حسابش ذخیره کند
> (`userProviderId`/`userModelId`). در این ریپو هیچ فراخوان‌کننده‌ای چنین درخواستی نمی‌فرستد.
