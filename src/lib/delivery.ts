import { Prisma } from "@prisma/client";
import { FREE_SHIPPING_THRESHOLD, SHIPPING_FEE, ZERO } from "./pricing.js";
import { badRequest } from "./errors.js";

/**
 * Yetkazib berish usullari.
 *
 * Ro'yxat frontend'dagi `data/checkout.ts` dan shu yerga ko'chdi. Sabab oddiy:
 * narxni mijoz tanlagan qiymatdan olish "next-day ni tanlab, narxini 0 qilib
 * yuborish" degani edi. Endi mijoz faqat `deliveryId` yuboradi, narxni server
 * shu ro'yxatdan oladi.
 */
export type DeliveryId = "standard" | "express" | "next-day";

export type DeliveryOption = {
  id: DeliveryId;
  label: string;
  /** Bepul chegaradan past bo'lganda to'lanadigan summa */
  price: Prisma.Decimal;
  minDays: number;
  maxDays: number;
};

export const DELIVERY_OPTIONS: readonly DeliveryOption[] = [
  // Standart narx `SHIPPING_FEE` dan olinadi: savat sahifasi ham, checkout ham
  // bitta raqamni ko'rsatishi kerak.
  { id: "standard", label: "Standard delivery", price: SHIPPING_FEE, minDays: 5, maxDays: 7 },
  { id: "express", label: "Express delivery", price: new Prisma.Decimal(18), minDays: 2, maxDays: 3 },
  { id: "next-day", label: "Next-day delivery", price: new Prisma.Decimal(28), minDays: 1, maxDays: 1 },
];

export const DELIVERY_IDS = DELIVERY_OPTIONS.map((o) => o.id) as [DeliveryId, ...DeliveryId[]];

export function findDeliveryOption(id: string): DeliveryOption {
  const option = DELIVERY_OPTIONS.find((o) => o.id === id);
  if (!option) throw badRequest(`Noma'lum yetkazish usuli: ${id}`);
  return option;
}

/**
 * Tanlangan usulning narxi.
 *
 * Bepul yetkazish faqat standart usulga tegishli: express uchun ham bepul
 * qilish "tezroq yetkazishni tekinga berish" bo'lardi. Frontend'dagi
 * `getShippingCost` da ham qoida aynan shunday edi.
 */
export const shippingFor = (option: DeliveryOption, subtotal: Prisma.Decimal): Prisma.Decimal =>
  option.id === "standard" && subtotal.gte(FREE_SHIPPING_THRESHOLD) ? ZERO : option.price;

const addDays = (from: Date, days: number): Date => {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return d;
};

/**
 * Taxminiy yetkazish oralig'i. Buyurtma berilgan paytda bir marta hisoblanib
 * DB'ga yoziladi — keyin "bugundan 5 kun" deb qayta hisoblansa, eski
 * buyurtmaning sanasi har ochilganda surilib ketardi.
 */
export const estimateDelivery = (option: DeliveryOption, placedAt: Date) => ({
  from: addDays(placedAt, option.minDays),
  to: addDays(placedAt, option.maxDays),
});

/** JSON javobi uchun: Decimal raqamga aylanadi. */
export const serializeDeliveryOption = (o: DeliveryOption) => ({
  id: o.id,
  label: o.label,
  price: o.price.toNumber(),
  minDays: o.minDays,
  maxDays: o.maxDays,
});

export { FREE_SHIPPING_THRESHOLD };
