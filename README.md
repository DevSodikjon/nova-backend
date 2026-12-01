# Nova Backend

`nova frontend` (Next.js 16) uchun REST API. Express 5 + TypeScript + PostgreSQL (Prisma 7).

## Nega bu backend kerak

Frontend ishlab turgan, lekin ishonchli emas edi:

- narx, soliq va yetkazish puli brauzerda hisoblanardi (`lib/card.ts`) — foydalanuvchi o'zgartira olardi;
- savat va wishlist `localStorage`da turardi — boshqa qurilmada yo'q, tahrirlash mumkin;
- zaxira (stock) statik — sotilganda kamaymaydi, ya'ni yo'q mahsulotni sotib olish mumkin;
- buyurtmalar `data/orders.ts`dagi bitta namunadan o'qilardi.

Backend'ning vazifasi — **pul va zaxirani serverda hisoblash**. Frontend yuborgan
raqamlarga hech qachon ishonilmaydi; u faqat "nima xohlayman"ni aytadi, "qancha turadi"ni
server aytadi.

## Autentifikatsiya

Parollar bilan ishlashni **Firebase Auth** qiladi (frontend'da allaqachon shunday).
Backend faqat tokenni tekshiradi:

```
Frontend  ──  Firebase Auth  ──→  ID token (JWT)
                                      │
                                      ▼
Backend  ──  JWKS orqali imzoni tekshirish  ──→  req.user
```

**Service account JSON ishlatilmaydi.** Firebase ID token — RS256 bilan imzolangan
JWT, Google uning ommaviy kalitlarini JWKS sifatida e'lon qiladi. Ya'ni tekshirish
uchun maxfiy kalit kerak emas, va serverda o'g'irlanadigan kalit saqlanmaydi.
Backend'da maxfiy ma'lumot sifatida faqat `DATABASE_URL` bor.

Parol hashlash, brute-force himoyasi, parol tiklash, MFA — bularning hammasi
Firebase tomonida. Parollar bizning serverga umuman kelmaydi, demak DB
o'g'irlansa ham yo'qoladigan parol yo'q.

**Provayder almashtirilsa**, faqat `src/lib/auth-provider.ts` o'zgaradi (~90 qator).
Qolgan kod `req.user` ni ko'radi, uning qayerdan kelganini bilmaydi.

Alohida `register` endpoint yo'q: Firebase'da ro'yxatdan o'tgan odam birinchi
so'rovida DB'da avtomatik yaratiladi (`requireUser`).

## Ishga tushirish

Talablar: Node ≥ 20.9, PostgreSQL ≥ 14.

```bash
# 1) Postgres (macOS / Homebrew)
brew install postgresql@18
brew services start postgresql@18
psql -d postgres -c "CREATE ROLE nova WITH LOGIN PASSWORD 'nova' CREATEDB;"
createdb -O nova nova

# 2) Sozlama
cp .env.example .env     # DATABASE_URL va FIREBASE_PROJECT_ID ni to'ldiring

# 3) Paketlar va jadvallar
npm install
npx prisma migrate dev

# 4) Server
npm run dev              # → http://localhost:4000
```

## Tekshirish

```bash
curl localhost:4000/health          # process tirikmi
curl localhost:4000/health/ready    # DB ham javob beradimi

npm test                                    # birlik testlari (DB kerak emas)
npm run token -- email@example.com parol    # haqiqiy ID token oladi
./scripts/smoke.sh email@example.com parol  # API oqimini to'liq sinaydi
```

`smoke.sh` haqiqiy token bilan auth, profil, manzil, savat va wishlist
oqimini uchdan-uchiga tekshiradi — narxni mijoz tomonidan aldashga urinish ham
shu yerda sinaladi.

## Endpointlar

| Method | Yo'l | Nima qiladi |
|---|---|---|
| GET | `/health` | Process holati |
| GET | `/health/ready` | DB bilan birga holat |
| GET | `/api/products` | Katalog — filtr, tartib, betlash |
| GET | `/api/products/:id` | Bitta mahsulot + "birga ko'rilgan" |
| GET | `/api/categories` | Kategoriyalar, soni va muqovasi |
| GET | `/api/filters` | Mavjud o'lchamlar, ranglar, narx oralig'i |
| GET | `/api/me` | Profil + buyurtma/wishlist/manzil/savat sonlari |
| PATCH | `/api/me` | Ism-familiyani o'zgartirish |
| GET | `/api/me/addresses` | Manzillar ro'yxati |
| POST | `/api/me/addresses` | Yangi manzil |
| PATCH | `/api/me/addresses/:id` | Manzilni o'zgartirish |
| DELETE | `/api/me/addresses/:id` | Manzilni o'chirish |
| GET | `/api/cart` | Savat + serverda hisoblangan summa |
| POST | `/api/cart` | Qo'shish (mavjud qatorga miqdor qo'shiladi) |
| PATCH | `/api/cart/:variantId` | Miqdorni belgilash |
| DELETE | `/api/cart/:variantId` | Qatorni olib tashlash |
| DELETE | `/api/cart` | Savatni bo'shatish |
| POST | `/api/cart/merge` | localStorage savatini ko'chirish |
| GET | `/api/wishlist` | Saqlanganlar: to'liq kartalar + `ids` |
| POST | `/api/wishlist` | Qo'shish (takroriy bosish xato bermaydi) |
| DELETE | `/api/wishlist/:productId` | Olib tashlash |
| POST | `/api/wishlist/merge` | localStorage ro'yxatini ko'chirish |

`/api/me*`, `/api/cart*` va `/api/wishlist*` endpointlari
`Authorization: Bearer <firebase-id-token>` talab qiladi.
Katalog (`/api/products`, `/api/categories`, `/api/filters`) ommaviy — token kerak emas.

### Katalog so'rovlari

```
GET /api/products?category=Dresses&size=M&color=Navy&min=100&max=300&sort=price-asc&page=2&limit=9
```

| Parametr | Qiymat |
|---|---|
| `q` | Nom va kategoriya bo'yicha qidiruv |
| `category` | Kategoriya nomi: `Dresses`, `Knitwear`, … |
| `size` / `color` | Faqat zaxirasi bor variantlar hisobga olinadi |
| `min` / `max` | Narx oralig'i |
| `sort` | `featured` (standart) · `new` · `price-asc` · `price-desc` |
| `page` / `limit` | Standart 1 va 9; `limit` maksimum 48 |

Bo'sh qiymat (`?q=`) filtrsiz deb qabul qilinadi — bo'sh maydonli forma xato bermaydi.

### Xato formati

```json
{ "error": { "code": "UNAUTHORIZED", "message": "Token muddati tugagan" } }
```

Validatsiya xatolarida `details` ham bo'ladi (qaysi maydon, nima sababdan).
Kutilmagan xatolarda batafsilot faqat log'ga tushadi, mijozga umumiy xabar boradi —
stack trace yoki SQL matni tashqariga chiqmaydi.

## Tuzilish

```
prisma/
  schema.prisma        Ma'lumot modeli
  migrations/          SQL migratsiyalar (git'da saqlanadi)
prisma.config.ts       Prisma 7: migration sozlamalari
src/
  env.ts               Muhit o'zgaruvchilari — startda tekshiriladi
  app.ts               Express ilovasi (middleware zanjiri)
  index.ts             Server, graceful shutdown, JWKS tekshiruvi
  lib/
    auth-provider.ts   ◄── ALMASHTIRILADIGAN auth qatlami
    prisma.ts          DB client (pg driver adapter)
    errors.ts          AppError va yordamchilar
    logger.ts          pino
    pricing.ts         Pul qoidalari: soliq, yetkazish, jami
    cart.ts            Savat mantiqi (zaxira chegarasi, muammolar)
    catalog.ts         Mahsulotni javobga aylantirish, zaxira holati
  middleware/
    auth.ts            requireAuth / requireUser / requireRole
    validate.ts        Zod bilan kirish tekshiruvi
    error.ts           Markazlashgan xato ishlovchi
  routes/
    health.ts
    me.ts
    products.ts
    catalog.ts
    cart.ts
    wishlist.ts
tests/                 Birlik testlari (vitest) — DB'ga ulanmaydi
scripts/
  get-token.ts         Test uchun haqiqiy ID token
  smoke.sh             API oqimini uchdan-uchiga sinash
```

Testlar `tests/` da, chunki `src/**` build'ga tushadi — `tsconfig.build.json`
ularni chiqarib tashlaydi, `npm run typecheck` esa baribir tekshiradi.

## Qabul qilingan qarorlar

**Pul `Decimal(10,2)`da.** `Float` bilan `0.1 + 0.2 ≠ 0.3` muammosi pul hisobida
tiyin yo'qotishga olib keladi. JSON javobiga chiqarishda `toNumber()` ishlatiladi.

**Buyurtma qatorlarida nusxa maydonlar.** `order_items` mahsulot nomi, rangi,
o'lchami va narxini buyurtma paytidagi holatda saqlaydi. Mahsulot keyin qimmatlashsa
yoki o'chirilsa ham, eski chek o'zgarmaydi.

**Karta raqami saqlanmaydi.** `orders`da faqat brend va oxirgi 4 raqam —
ko'rsatish uchun yetarli, PCI DSS talablari ostiga tushmaydi.

**Bitta asosiy manzil qoidasi tranzaksiyada.** Yangisi asosiy bo'lganda eskisidan
belgi olinadi; ikki yozuv birga o'zgarganligi uchun `$transaction`.

**`trust proxy` yoqilgan.** Rate limiting haqiqiy IP ga tayanadi; proxy ortida
bu bo'lmasa hamma so'rov bitta IP dan ko'rinadi.

**JWKS startup tekshiruvi.** Kalitlar manzilidagi bitta harf xatosi hech qanday
xato bermaydi — shunchaki har bir token 401 bo'ladi. Shuning uchun server ishga
tushganda manba ochilishini tekshirib, log'ga yozadi.

## Katalog haqida

**Ma'lumot manbasi** — `prisma/seed-data/products.json`, frontend'dagi
`data/products.ts` dan chiqarilgan (11 mahsulot, 113 variant). `npm run db:seed`
qayta ishga tushirilsa dublikat yaratmaydi: upsert ishlatiladi.

**Kategoriya uch maydonda.** `category` to'liq matn ("Dresses · New season"),
`categoryName` filtr uchun ("Dresses"), `categoryGroup` guruh ("Clothing").
Har so'rovda matnni bo'lib yurish indekslanmaydi, shuning uchun bo'lish seed
paytida bir marta bajariladi.

**Zaxira holati serverda hisoblanadi.** `stockStatus` va `totalStock` javobga
qo'shiladi. Oldin bu hisob frontend'dagi `lib/stock.ts` da edi — chegarani
brauzerda o'zgartirib bo'lardi.

**`size` va `color` birga berilsa, ular bir variantda uchrashi shart emas:**
"M o'lchamda bor" va "Navy rangda bor" alohida tekshiriladi. Bu frontend'dagi
`lib/shop.ts` xatti-harakatini saqlaydi. Qattiqroq qoida kerak bo'lsa
(aynan "Navy rangning M o'lchami"), `buildWhere` dagi `AND` bitta `some`
shartiga birlashtiriladi.

## Savat va saqlanganlar

Ikkisi ham DB'da, foydalanuvchiga bog'langan holda turadi. `localStorage`da
savat boshqa qurilmada yo'qolardi va brauzerda tahrirlanardi — "3 dona"ni
"300 dona" qilib yozib qo'yish mumkin edi.

**Pul serverda hisoblanadi.** Soliq (8%), yetkazish ($15, $150 dan oshsa bepul)
va jami summa `src/lib/pricing.ts` da. Qiymatlar frontend'dagi `lib/card.ts`
bilan bir xil, lekin endi javobda server aytgan raqam keladi. Mijoz tanasida
`unitPrice` yuborsa, Zod uni jimgina tashlab yuboradi.

Bo'sh savatda yetkazish puli 0. Frontend'da bu $15 ko'rsatardi, chunki
`0 < 150` sharti to'g'ri edi.

**Qator kaliti — `variantId`.** Frontend savat qatorini `(productId, color, size)`
uchligi bilan belgilardi; DB'da `variants` jadvalida shu uchlik allaqachon unique,
demak bitta id yetarli. Eski format ham qabul qilinadi (`productId + color + size`),
shuning uchun localStorage'dagi savatni ko'chirish uchun alohida konvertor
kerak emas — `POST /api/cart/merge` o'zi tushunadi.

**Zaxiradan oshsa xato emas, chegara.** "3 ta qo'shaman" degan odamga 2 ta
qolganini aytish, savatini bo'sh qoldirishdan foydali: miqdor zaxiraga
tenglashadi va javobda `result.adjusted: true` keladi. Umuman tugagan bo'lsa —
409. Chegaralash tranzaksiya ichida bajariladi, chunki "borini o'qib, ustiga
qo'shib, chegaraga solish" uch qadam.

**Savatdagi muammolar qatorni o'chirmaydi.** Mahsulot sotuvdan chiqishi yoki
zaxira kamayishi mumkin. Bunda qator `issue` oladi
(`UNAVAILABLE` · `OUT_OF_STOCK` · `QTY_EXCEEDS_STOCK`), `checkoutReady: false`
bo'ladi, lekin ko'rsatilgan summa jimgina o'zgarmaydi — qoida bitta: savatda
nima bo'lsa, summa shuni qo'shadi. Nimani tuzatish kerakligini `issues` aytadi.

**Har javobda butun savat qaytadi.** Frontend o'z holatini qaytadan
hisoblamasin, serverdagi haqiqatni olsin: ikki tab ochilsa yoki so'rov
yo'qolsa, qisman javob bilan holat ajrab ketardi.

**Wishlist'da `toggle` yo'q**, `POST` va `DELETE` bor. Qaysi biri kerakligini
frontend biladi — javobdagi `ids` unda allaqachon turadi. `POST` ikki marta
kelsa xato bermaydi (`upsert`): sekin tarmoqda yurakchani ikki marta bosish
oddiy hol.

Sotuvdan chiqarilgan mahsulot wishlist javobiga tushmaydi, lekin yozuv DB'da
qoladi — mahsulot qaytsa, odamning saqlagani ham qaytadi.

## Checkout va buyurtmalar

`POST /api/orders` bitta tranzaksiyada beshta ishni bajaradi: savatni o'qiydi,
har qatorni qayta tekshiradi, savatni bo'shatadi, zaxirani kamaytiradi va
buyurtmani yozadi. Oraliqda biror shart buzilsa hammasi orqaga qaytadi —
"pul hisoblandi, lekin zaxira kamaymadi" degan holat bo'lmaydi.

**Mijoz summa yubormaydi.** Tanada faqat `deliveryId`, manzil va email bor.
Narx DB'dagi mahsulotdan, yetkazish puli esa serverdagi ro'yxatdan olinadi
(`src/lib/delivery.ts`). Ro'yxat frontend'dagi `data/checkout.ts` dan shu
yerga ko'chdi: aks holda "next-day ni tanlab, narxini 0 deb yuborish" mumkin
edi. Bepul yetkazish faqat standart usulga tegishli.

**Zaxira shartli yangilash bilan kamayadi:**
`updateMany({ where: { id, stock: { gte: qty } }, data: { decrement } })`.
Shartni DB o'zi tekshirgani uchun "o'qidim, yetarli edi" bilan "kamaytirdim"
orasiga boshqa buyurtma tushib ketolmaydi. 0 ta qator yangilansa — kimdir
ulgurgan, tranzaksiya to'xtaydi.

**Ikki marta bosishdan himoya savatning o'zi.** Savat tranzaksiya ichida
bo'shaydi; ikkinchi so'rov o'sha qatorlarni kutadi, birinchisi commit
qilgach 0 ta o'chiradi va to'xtaydi. Ya'ni bitta savatdan ikkita buyurtma
chiqmaydi — buning uchun alohida idempotency jadvali kerak emas.

**Buyurtma qatorlari — nusxa.** `OrderItem` da nom, rang, o'lcham, rasm va
narx o'sha paytdagi holicha yoziladi. Mahsulot keyin o'chirilsa yoki narxi
o'zgarsa ham buyurtma o'qiladi va odam to'lagan summa o'zgarmaydi. Shu
sababli javobdagi summa qayta hisoblanmaydi, DB ustunlaridan olinadi.

**To'lov hali ulanmagan.** Buyurtma `PLACED` holatida, `paidAt` bo'sh
yaratiladi. Karta raqami, muddati va CVC serverga umuman kelmaydi —
frontend ularni tekshiradi va tashlab yuboradi. Ixtiyoriy `payment` maydoni
faqat ko'rsatish uchun: `last4` aynan to'rt raqam bo'lishi shart, aks holda
to'liq karta raqamini shu maydonga tiqib yuborish mumkin bo'lardi. Stripe
qo'shilganda `paidAt` va holat oqimi shu zaminning ustiga tushadi.

**Id `NVA-10482` ko'rinishida**, tasodifiy besh raqam. Oldindan "band
emasmi" deb tekshirish yordam bermaydi (tekshiruv bilan yozuv orasiga
boshqa so'rov tushadi), shuning uchun unique cheklov ishlaydi va P2002
kelganda yangi id bilan qayta uriniladi.

`GET /api/orders` tarixni betlab qaytaradi, `GET /api/orders/:id` bittasini.
Begona buyurtma uchun javob "ruxsat yo'q" emas, **404** — aks holda id
terib, qaysi buyurtma mavjudligini bilib olish mumkin edi.

## Keyingi qadamlar

- [x] Savat va wishlist (localStorage o'rniga)
- [x] Checkout: tranzaksiya ichida zaxira kamayishi, serverda narx hisobi
- [x] Buyurtmalar tarixi (`GET /api/orders`, `GET /api/orders/:id`)
- [x] Frontend'ni ulash: checkout `POST /api/orders` ga ketadi,
      `data/checkout.ts`, `data/orders.ts` va `data/products.ts` o'chdi
- [ ] Buyurtma holatini kuzatish va admin endpointlari (`requireAdmin`
      tayyor) — ATAYLAB kechiktirilgan: admin paneli qurilganda ikkisi
      birga loyihalanadi. Shu sababli buyurtma `PLACED` da qotib qoladi
      va frontend'dagi timeline'ning faqat birinchi nuqtasi yonadi.
- [ ] To'lov (Stripe) — `paidAt` va `payment*` maydonlari tayyor turibdi
- [ ] Testlar: pul, savat va buyurtma mantiqi qoplangan, route'lar hali yo'q
- [ ] OpenAPI hujjat
