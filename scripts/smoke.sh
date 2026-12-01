#!/usr/bin/env bash
# API oqimini uchdan-uchiga sinaydi: auth, profil, manzil, savat, wishlist, checkout.
#
# Checkout bo'limi haqiqiy buyurtma yaratadi va zaxirani kamaytiradi —
# shuning uchun lokal DB'da ishlatish ma'qul (BASE standart holatda localhost).
#
#   ./scripts/smoke.sh <email> <parol>            — mavjud akkaunt
#   ./scripts/smoke.sh <email> <parol> --signup   — yangi akkaunt yaratadi
#
set -uo pipefail

BASE="${BASE:-http://localhost:4000}"
EMAIL="${1:?email kerak}"
PASSWORD="${2:?parol kerak}"
SIGNUP="${3:-}"

pass=0
fail=0

# kutilgan_kod  izoh  curl_argumentlari...
check() {
  local want="$1" label="$2"; shift 2
  local body code
  body=$(curl -s -m 10 -w $'\n%{http_code}' "$@")
  code="${body##*$'\n'}"
  body="${body%$'\n'*}"

  if [ "$code" = "$want" ]; then
    printf '  \033[32m✓\033[0m %-44s %s\n' "$label" "$code"
    pass=$((pass + 1))
  else
    printf '  \033[31m✗\033[0m %-44s %s (kutilgan %s)\n' "$label" "$code" "$want"
    printf '      %s\n' "$body"
    fail=$((fail + 1))
  fi
  LAST_BODY="$body"
}

printf '\n\033[1mNova API sinovi\033[0m — %s\n\n' "$BASE"

# ── 1. Server ──────────────────────────────────────────────────────
echo "Server:"
check 200 "GET /health" "$BASE/health"
check 200 "GET /health/ready (DB)" "$BASE/health/ready"

# ── 2. Token yo'q yoki yaroqsiz → kirish yo'q ──────────────────────
echo
echo "Himoya (token yo'q / yaroqsiz):"
check 401 "GET /api/me  tokensiz" "$BASE/api/me"
check 401 "GET /api/me  axlat token" -H "Authorization: Bearer axlat" "$BASE/api/me"
check 401 "GET /api/me  Bearer prefiksisiz" -H "Authorization: abc.def.ghi" "$BASE/api/me"
check 404 "GET /nosuch" "$BASE/nosuch"

# ── 3. Haqiqiy token olamiz ────────────────────────────────────────
echo
echo "Firebase'dan token:"
if ! TOKEN=$(npx tsx scripts/get-token.ts "$EMAIL" "$PASSWORD" $SIGNUP); then
  printf $'  \033[31m✗\033[0m token olinmadi — yuqoridagi xabarni o\'qing\n'
  exit 1
fi
printf '  \033[32m✓\033[0m token olindi (%s belgi)\n' "${#TOKEN}"

AUTH=(-H "Authorization: Bearer $TOKEN")
JSON=(-H "content-type: application/json")

# ── 4. Haqiqiy token bilan ─────────────────────────────────────────
echo
echo "Haqiqiy token bilan:"
check 200 "GET /api/me" "${AUTH[@]}" "$BASE/api/me"
echo "      $LAST_BODY"

check 200 "PATCH /api/me (ism o'zgartirish)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
  -d '{"firstName":"Smoke","lastName":"Test"}' "$BASE/api/me"

check 422 "PATCH /api/me (bo'sh ism → rad)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
  -d '{"firstName":""}' "$BASE/api/me"

check 200 "PATCH /api/me (role o'zgartirishga urinish)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
  -d '{"firstName":"Smoke","role":"ADMIN"}' "$BASE/api/me"
case "$LAST_BODY" in
  *'"role":"ADMIN"'*) printf $'      \033[31m✗ XAVF: role o\'zgartirildi!\033[0m\n'; fail=$((fail+1));;
  *) printf $'      \033[32m✓\033[0m role o\'zgarmadi (CUSTOMER)\n'; pass=$((pass+1));;
esac

# ── 5. Manzillar ───────────────────────────────────────────────────
echo
echo "Manzillar:"
check 201 "POST /api/me/addresses" -X POST "${AUTH[@]}" "${JSON[@]}" \
  -d '{"name":"Smoke Test","street":"42 Mercer Street","city":"New York","state":"NY","zip":"10013"}' \
  "$BASE/api/me/addresses"

ADDR_ID=$(printf '%s' "$LAST_BODY" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
case "$LAST_BODY" in
  *'"isDefault":true'*) printf $'      \033[32m✓\033[0m birinchi manzil avtomatik asosiy bo\'ldi\n'; pass=$((pass+1));;
  *) printf $'      \033[31m✗\033[0m birinchi manzil asosiy bo\'lmadi\n'; fail=$((fail+1));;
esac

check 422 "POST /api/me/addresses (bo'sh street → rad)" -X POST "${AUTH[@]}" "${JSON[@]}" \
  -d '{"name":"X","street":"","city":"NY","state":"NY","zip":"10013"}' "$BASE/api/me/addresses"

check 200 "GET /api/me/addresses" "${AUTH[@]}" "$BASE/api/me/addresses"

if [ -n "$ADDR_ID" ]; then
  check 404 "PATCH boshqa odamning manzili (soxta id)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
    -d '{"city":"Hacked"}' "$BASE/api/me/addresses/soxta-id-12345"
  check 200 "PATCH o'z manzilim" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
    -d '{"city":"Brooklyn"}' "$BASE/api/me/addresses/$ADDR_ID"
  check 204 "DELETE o'z manzilim (tozalash)" -X DELETE "${AUTH[@]}" "$BASE/api/me/addresses/$ADDR_ID"
fi

# ── 6. Savat ───────────────────────────────────────────────────────
echo
echo "Savat:"
check 401 "GET /api/cart tokensiz" "$BASE/api/cart"

# Haqiqiy variant katalogdan olinadi — qo'lda yozilgan id eskiradi.
# Zaxirasi eng ko'p variant tanlanadi va kamida 4 ta bo'lishi talab qiladi:
# sinov ketma-ketligi 2+1+1 = 4 donaga yetadi, undan kam bo'lsa kod miqdorni
# to'g'ri chegaralaydi, sinov esa buni "yiqildi" deb ko'rsatadi.
#
# DIQQAT: node scripti bitta apostrofli satr ichida — ichida apostrof
# ISHLATILMAYDI, aks holda satr uzilib ketadi. Izohlar shu yerda, tashqarida.
CATALOG=$(curl -s -m 10 "$BASE/api/products?limit=1" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const p = JSON.parse(s).products?.[0];
  const v = [...(p?.variants ?? [])].sort((a, b) => b.stock - a.stock)[0];
  if (!v || v.stock < 4) { process.exit(1); }
  console.log([p.id, v.id, v.color, v.size, v.stock, p.price].join("\n"));
});')

if [ -z "$CATALOG" ]; then
  printf $'  \033[31m✗\033[0m zaxirasi ≥ 4 bo\'lgan variant topilmadi — seed ishga tushganmi?\n'
  fail=$((fail + 1))
else
  PRODUCT_ID=$(sed -n 1p <<<"$CATALOG")
  VARIANT_ID=$(sed -n 2p <<<"$CATALOG")
  COLOR=$(sed -n 3p <<<"$CATALOG")
  SIZE=$(sed -n 4p <<<"$CATALOG")
  STOCK=$(sed -n 5p <<<"$CATALOG")
  PRICE=$(sed -n 6p <<<"$CATALOG")
  printf '  variant: %s · %s/%s · zaxira %s · $%s\n' "$PRODUCT_ID" "$COLOR" "$SIZE" "$STOCK" "$PRICE"

  # Avvalgi sinovdan qolgani bo'lmasin
  check 200 "DELETE /api/cart (boshlanishida tozalash)" -X DELETE "${AUTH[@]}" "$BASE/api/cart"

  check 201 "POST /api/cart (variantId bilan, 2 dona)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":2}" "$BASE/api/cart"

  check 201 "POST /api/cart (yana 1 → miqdor qo'shiladi)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":1}" "$BASE/api/cart"
  case "$LAST_BODY" in
    *'"count":3'*) printf $'      \033[32m✓\033[0m miqdor qo\'shildi (2+1=3)\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m miqdor qo\'shilmadi\n'; fail=$((fail+1));;
  esac

  check 201 "POST /api/cart (productId+color+size)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"productId\":\"$PRODUCT_ID\",\"color\":\"$COLOR\",\"size\":\"$SIZE\",\"qty\":1}" "$BASE/api/cart"
  case "$LAST_BODY" in
    *'"count":4'*) printf $'      \033[32m✓\033[0m bir xil variantga tushdi (yangi qator ochilmadi)\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m alohida qator ochildi\n'; fail=$((fail+1));;
  esac

  check 422 "POST /api/cart (qty: 0 → rad)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":0}" "$BASE/api/cart"

  check 422 "POST /api/cart (bo'sh tana → rad)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d '{}' "$BASE/api/cart"

  check 404 "POST /api/cart (yo'q variant)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d '{"variantId":"soxta-variant-12345","qty":1}' "$BASE/api/cart"

  check 201 "POST /api/cart (zaxiradan ko'p → chegaralanadi)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":99}" "$BASE/api/cart"
  case "$LAST_BODY" in
    *"\"count\":$STOCK"*) printf $'      \033[32m✓\033[0m zaxiraga tenglashtirildi (%s)\n' "$STOCK"; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m zaxiradan oshib ketdi\n'; fail=$((fail+1));;
  esac

  check 200 "PATCH /api/cart/:variantId (qty = 1)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
    -d '{"qty":1}' "$BASE/api/cart/$VARIANT_ID"

  check 404 "PATCH /api/cart (savatda yo'q variant)" -X PATCH "${AUTH[@]}" "${JSON[@]}" \
    -d '{"qty":1}' "$BASE/api/cart/soxta-variant-12345"

  # Narxni mijoz aytmaydi: yuborilgan unitPrice/price jimgina tashlanadi
  check 201 "POST /api/cart (narxni aldashga urinish)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":1,\"unitPrice\":1,\"price\":1,\"lineTotal\":1}" \
    "$BASE/api/cart"
  check 200 "GET /api/cart" "${AUTH[@]}" "$BASE/api/cart"
  EXPECTED_SUBTOTAL=$(node -e "console.log(Math.round($PRICE * 2 * 100) / 100)")
  case "$LAST_BODY" in
    *"\"subtotal\":$EXPECTED_SUBTOTAL"*) printf $'      \033[32m✓\033[0m subtotal serverda hisoblandi ($%s), yuborilgan narx e\'tiborsiz\n' "$EXPECTED_SUBTOTAL"; pass=$((pass+1));;
    *) printf $'      \033[31m✗ XAVF: subtotal kutilgandan farq qiladi (kutilgan %s)\033[0m\n' "$EXPECTED_SUBTOTAL"; fail=$((fail+1));;
  esac
  case "$LAST_BODY" in
    *'"tax":'*'"total":'*'"checkoutReady":'*) printf $'      \033[32m✓\033[0m javobda soliq, jami va checkoutReady bor\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m javobda summa maydonlari yo\'q\n'; fail=$((fail+1));;
  esac

  check 200 "GET /api/me (stats savatni ko'rsatadi)" "${AUTH[@]}" "$BASE/api/me"
  case "$LAST_BODY" in
    *'"cartItems":2'*) printf $'      \033[32m✓\033[0m stats.cartItems = 2\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m stats.cartItems mos emas\n'; fail=$((fail+1));;
  esac

  check 200 "DELETE /api/cart/:variantId" -X DELETE "${AUTH[@]}" "$BASE/api/cart/$VARIANT_ID"
  check 404 "DELETE /api/cart/:variantId (ikkinchi marta)" -X DELETE "${AUTH[@]}" "$BASE/api/cart/$VARIANT_ID"

  check 200 "POST /api/cart/merge (localStorage savati)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"items\":[{\"productId\":\"$PRODUCT_ID\",\"color\":\"$COLOR\",\"size\":\"$SIZE\",\"qty\":1},{\"productId\":\"yoq-mahsulot\",\"color\":\"Navy\",\"size\":\"M\",\"qty\":1}]}" \
    "$BASE/api/cart/merge"
  case "$LAST_BODY" in
    *'"merged":1'*) printf $'      \033[32m✓\033[0m yaroqli qator ko\'chdi, yaroqsizi butun so\'rovni yiqitmadi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m merge natijasi kutilgandek emas\n'; fail=$((fail+1));;
  esac

  check 200 "DELETE /api/cart (tozalash)" -X DELETE "${AUTH[@]}" "$BASE/api/cart"
  case "$LAST_BODY" in
    *'"count":0'*) printf $'      \033[32m✓\033[0m savat bo\'shadi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m savat bo\'shamadi\n'; fail=$((fail+1));;
  esac

  # ── 7. Saqlanganlar ──────────────────────────────────────────────
  echo
  echo "Saqlanganlar (wishlist):"
  check 401 "GET /api/wishlist tokensiz" "$BASE/api/wishlist"

  check 201 "POST /api/wishlist" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"productId\":\"$PRODUCT_ID\"}" "$BASE/api/wishlist"

  check 201 "POST /api/wishlist (ikkinchi marta → xato yo'q)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"productId\":\"$PRODUCT_ID\"}" "$BASE/api/wishlist"
  case "$LAST_BODY" in
    *'"count":1'*) printf $'      \033[32m✓\033[0m dublikat yaratilmadi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m dublikat paydo bo\'ldi\n'; fail=$((fail+1));;
  esac

  check 404 "POST /api/wishlist (yo'q mahsulot)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d '{"productId":"yoq-mahsulot-12345"}' "$BASE/api/wishlist"

  check 200 "GET /api/wishlist" "${AUTH[@]}" "$BASE/api/wishlist"
  case "$LAST_BODY" in
    *"\"$PRODUCT_ID\""*) printf $'      \033[32m✓\033[0m ro\'yxatda mahsulot bor (ids + to\'liq karta)\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m ro\'yxat bo\'sh\n'; fail=$((fail+1));;
  esac

  check 200 "DELETE /api/wishlist/:productId" -X DELETE "${AUTH[@]}" "$BASE/api/wishlist/$PRODUCT_ID"
  check 404 "DELETE /api/wishlist (ikkinchi marta)" -X DELETE "${AUTH[@]}" "$BASE/api/wishlist/$PRODUCT_ID"

  check 200 "POST /api/wishlist/merge" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"productIds\":[\"$PRODUCT_ID\",\"yoq-mahsulot\"]}" "$BASE/api/wishlist/merge"
  case "$LAST_BODY" in
    *'"merged":1'*'"skipped":["yoq-mahsulot"]'*) printf $'      \033[32m✓\033[0m yaroqsiz slug skipped da aytildi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m✗\033[0m merge natijasi kutilgandek emas\n'; fail=$((fail+1));;
  esac

  check 200 "DELETE /api/wishlist/:productId (tozalash)" -X DELETE "${AUTH[@]}" "$BASE/api/wishlist/$PRODUCT_ID"

  # ── 8. Checkout ──────────────────────────────────────────────────
  #
  # DIQQAT: bu bo'lim HAQIQIY buyurtma yaratadi va zaxirani kamaytiradi.
  # Buyurtmani API orqali o'chirib bo'lmaydi (ataylab: buyurtma tarixi
  # yozuv bo'lib qolishi kerak), shuning uchun smoke'ni lokal DB'da
  # ishlatish ma'qul — BASE standart holatda localhost.
  echo
  echo "Checkout:"
  check 401 "GET /api/orders tokensiz" "$BASE/api/orders"
  check 401 "POST /api/orders tokensiz" -X POST "${JSON[@]}" -d '{}' "$BASE/api/orders"

  check 200 "GET /api/delivery-options (ommaviy)" "$BASE/api/delivery-options"
  case "$LAST_BODY" in
    *'"standard"'*'"express"'*'"next-day"'*) printf $'      \033[32m\xe2\x9c\x93\033[0m uchala usul va bepul chegara serverdan\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m yetkazish ro\'yxati kutilgandek emas\n'; fail=$((fail+1));;
  esac

  SHIP='"shipping":{"firstName":"Smoke","lastName":"Test","street":"1 Test Street","city":"New York","state":"NY","zip":"10013"}'

  check 422 "POST /api/orders (bo'sh tana)" -X POST "${AUTH[@]}" "${JSON[@]}" -d '{}' "$BASE/api/orders"

  check 422 "POST /api/orders (noma'lum yetkazish usuli)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"email\":\"smoke@example.com\",\"deliveryId\":\"teleport\",$SHIP}" "$BASE/api/orders"

  # last4 maydoniga to'liq karta raqamini tiqib bo'lmasligi kerak
  check 422 "POST /api/orders (last4 o'rniga to'liq karta)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"email\":\"smoke@example.com\",\"deliveryId\":\"standard\",$SHIP,\"payment\":{\"last4\":\"4242424242424242\"}}" \
    "$BASE/api/orders"

  check 409 "POST /api/orders (savat bo'sh)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"email\":\"smoke@example.com\",\"deliveryId\":\"standard\",$SHIP}" "$BASE/api/orders"

  # Endi haqiqiy buyurtma: savatga bitta dona qo'shamiz
  check 201 "POST /api/cart (checkout uchun 1 dona)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"variantId\":\"$VARIANT_ID\",\"qty\":1}" "$BASE/api/cart"

  check 201 "POST /api/orders (buyurtma berildi)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"email\":\"smoke@example.com\",\"deliveryId\":\"express\",$SHIP,\"payment\":{\"brand\":\"Visa\",\"last4\":\"4242\",\"name\":\"Smoke Test\"}}" \
    "$BASE/api/orders"

  ORDER_ID=$(grep -o 'NVA-[0-9][0-9]*' <<<"$LAST_BODY" | head -1)
  if [ -n "$ORDER_ID" ]; then
    printf '      buyurtma: %s\n' "$ORDER_ID"
    pass=$((pass+1))
  else
    printf $'      \033[31m\xe2\x9c\x97\033[0m buyurtma id topilmadi\n'; fail=$((fail+1))
  fi

  case "$LAST_BODY" in
    *'"shipping":18'*) printf $'      \033[32m\xe2\x9c\x93\033[0m express narxi serverdan (18)\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m yetkazish narxi kutilgandek emas\n'; fail=$((fail+1));;
  esac

  case "$LAST_BODY" in
    *'"paidAt":null'*) printf $'      \033[32m\xe2\x9c\x93\033[0m to\'lov hali yo\'q (paidAt bo\'sh)\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m paidAt kutilgandek emas\n'; fail=$((fail+1));;
  esac

  check 200 "GET /api/cart (buyurtmadan keyin bo'sh)" "${AUTH[@]}" "$BASE/api/cart"
  case "$LAST_BODY" in
    *'"count":0'*) printf $'      \033[32m\xe2\x9c\x93\033[0m savat buyurtmadan keyin tozalandi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m savat tozalanmadi\n'; fail=$((fail+1));;
  esac

  check 409 "POST /api/orders (ikkinchi marta → dublikat yo'q)" -X POST "${AUTH[@]}" "${JSON[@]}" \
    -d "{\"email\":\"smoke@example.com\",\"deliveryId\":\"standard\",$SHIP}" "$BASE/api/orders"

  check 200 "GET /api/orders (tarix)" "${AUTH[@]}" "$BASE/api/orders"
  case "$LAST_BODY" in
    *"$ORDER_ID"*) printf $'      \033[32m\xe2\x9c\x93\033[0m buyurtma tarixda ko\'rinadi\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m buyurtma tarixda yo\'q\n'; fail=$((fail+1));;
  esac

  check 200 "GET /api/orders/:id" "${AUTH[@]}" "$BASE/api/orders/$ORDER_ID"
  case "$LAST_BODY" in
    *'"placed"'*) printf $'      \033[32m\xe2\x9c\x93\033[0m timeline birinchi bosqich bilan\n'; pass=$((pass+1));;
    *) printf $'      \033[31m\xe2\x9c\x97\033[0m timeline bo\'sh\n'; fail=$((fail+1));;
  esac

  check 404 "GET /api/orders/:id (begona buyurtma)" "${AUTH[@]}" "$BASE/api/orders/NVA-00000"
fi

# ── Natija ─────────────────────────────────────────────────────────
printf '\n─────────────────────────────\n'
if [ "$fail" -eq 0 ]; then
  printf $'\033[32m%d o\'tdi\033[0m, %d yiqildi\n\n' "$pass" "$fail"
else
  printf $'%d o\'tdi, \033[31m%d yiqildi\033[0m\n\n' "$pass" "$fail"
  exit 1
fi
