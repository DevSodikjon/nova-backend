// Faqat Decimal klassi kerak. `lib/prisma.js` dan olsak, pul qoidalarini
// sinash uchun ham DB ulanishi va muhit sozlamalari kerak bo'lib qolardi.
import { Prisma } from "@prisma/client";

/**
 * Pul qoidalari.
 *
 * Qiymatlar frontend'dagi `lib/card.ts` bilan bir xil, lekin endi SERVERDA.
 * Oldin soliq va yetkazish puli brauzerda hisoblanardi — ya'ni foydalanuvchi
 * DevTools'da `TAX_RATE` ni 0 qilib ham "to'lov"ga o'tib ketardi. Endi frontend
 * bu raqamlarni faqat KO'RSATADI; qancha turishini server aytadi.
 */
export const TAX_RATE = new Prisma.Decimal("0.08");
export const FREE_SHIPPING_THRESHOLD = new Prisma.Decimal(150);
export const SHIPPING_FEE = new Prisma.Decimal(15);

export const ZERO = new Prisma.Decimal(0);

/**
 * Tiyinga yaxlitlash.
 *
 * Decimal arifmetikasi aniq (`0.1 + 0.2 === 0.3`), lekin ko'paytirishdan keyin
 * kasr uzayib ketadi: 0.08 × 33.33 = 2.6664. Pul maydonlari `Decimal(10,2)`
 * bo'lgani uchun DB baribir kesadi — kesishni o'zimiz, bir xil qoida bilan
 * (yarmi yuqoriga) qilamiz, toki `subtotal + shipping + tax === total` bo'lsin.
 */
export const money = (value: Prisma.Decimal): Prisma.Decimal =>
  value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);

export type PriceLine = {
  unitPrice: Prisma.Decimal;
  qty: number;
};

export type Totals = {
  subtotal: Prisma.Decimal;
  shipping: Prisma.Decimal;
  tax: Prisma.Decimal;
  total: Prisma.Decimal;
};

/** Bitta qatorning summasi: narx × miqdor. */
export const lineTotal = (line: PriceLine): Prisma.Decimal =>
  money(line.unitPrice.mul(line.qty));

/**
 * Savat yoki buyurtma summasini hisoblaydi.
 *
 * `shippingOverride` — checkout'da yetkazish usuli tanlanganda ("express" va
 * h.k.). Berilmasa standart qoida: `FREE_SHIPPING_THRESHOLD` dan oshsa bepul.
 *
 * Bo'sh savatda yetkazish puli 0 bo'ladi. Frontend'da bunday emas edi: bo'sh
 * savat ham $15 "yetkazish" ko'rsatardi, chunki 0 < 150.
 */
export function computeTotals(lines: PriceLine[], shippingOverride?: Prisma.Decimal): Totals {
  const subtotal = money(lines.reduce((sum, line) => sum.add(lineTotal(line)), ZERO));

  const shipping =
    shippingOverride ??
    (subtotal.isZero() || subtotal.gte(FREE_SHIPPING_THRESHOLD) ? ZERO : SHIPPING_FEE);

  const tax = money(subtotal.mul(TAX_RATE));
  const total = money(subtotal.add(shipping).add(tax));

  return { subtotal, shipping, tax, total };
}

/** JSON javobi uchun: Decimal'lar raqamga aylanadi. */
export const serializeTotals = (t: Totals) => ({
  subtotal: t.subtotal.toNumber(),
  shipping: t.shipping.toNumber(),
  tax: t.tax.toNumber(),
  total: t.total.toNumber(),
  // Frontend "yana $X qolsa yetkazish bepul" bannerini ko'rsatadi — chegarani
  // o'zi bilmasligi uchun server aytadi.
  freeShippingThreshold: FREE_SHIPPING_THRESHOLD.toNumber(),
  amountToFreeShipping: money(
    Prisma.Decimal.max(ZERO, FREE_SHIPPING_THRESHOLD.sub(t.subtotal)),
  ).toNumber(),
});
