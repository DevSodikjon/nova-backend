import { randomInt } from "node:crypto";
import { Prisma, type OrderStep } from "@prisma/client";
import type { Prisma as PrismaTypes } from "@prisma/client";
import { prisma, toNumber } from "./prisma.js";
import { computeTotals, lineTotal } from "./pricing.js";
import { cartInclude, type CartIssue } from "./cart.js";
import { conflict } from "./errors.js";
import { estimateDelivery, findDeliveryOption, shippingFor } from "./delivery.js";

/** Qaytarish muddati. Buyurtma paytida bir marta hisoblanib DB'ga yoziladi. */
export const RETURN_WINDOW_DAYS = 30;

/** Id to'qnashganda nechta urinish qilinadi. */
const ORDER_ID_ATTEMPTS = 5;

/**
 * DB enum'i → frontend kaliti.
 *
 * Frontend `"in-transit"` kabi chiziqcha bilan yozadi (`data/orders.ts` dagi
 * `StepKey`), Postgres enum'ida esa `IN_TRANSIT`. Tarjima bitta joyda tursin.
 */
const STEP_KEY = {
  PLACED: "placed",
  CONFIRMED: "confirmed",
  PREPARED: "prepared",
  IN_TRANSIT: "in-transit",
  DELIVERED: "delivered",
  CANCELLED: "cancelled",
} as const satisfies Record<OrderStep, string>;

export type StepKey = (typeof STEP_KEY)[OrderStep];

export const orderInclude = {
  items: { orderBy: { id: "asc" } },
  events: { orderBy: { at: "asc" } },
} satisfies PrismaTypes.OrderInclude;

export type OrderRow = PrismaTypes.OrderGetPayload<{ include: typeof orderInclude }>;

const addDays = (from: Date, days: number): Date => {
  const d = new Date(from);
  d.setDate(d.getDate() + days);
  return d;
};

/**
 * Buyurtma javobi.
 *
 * Summa QAYTA HISOBLANMAYDI — DB'dagi ustunlardan olinadi. Buyurtma paytidagi
 * narx qotib qolishi kerak: mahsulot narxi ertaga o'zgarsa, odam to'lagan
 * summa o'zgarmasligi shart. Qatorlardagi nom/rang/rasm ham o'sha paytdagi
 * nusxa, shuning uchun mahsulot o'chirilgan bo'lsa ham buyurtma o'qiladi.
 */
export function serializeOrder(order: OrderRow) {
  const items = order.items.map((item) => ({
    variantId: item.variantId,
    productId: item.productId,
    name: item.name,
    color: item.color,
    size: item.size,
    image: item.image,
    qty: item.qty,
    unitPrice: toNumber(item.unitPrice),
    lineTotal: lineTotal({ unitPrice: item.unitPrice, qty: item.qty }).toNumber(),
  }));

  return {
    id: order.id,
    status: STEP_KEY[order.status],
    placedAt: order.placedAt,
    updatedAt: order.updatedAt,
    email: order.email,

    address: {
      name: order.shipName,
      street: order.shipStreet,
      apartment: order.shipApartment,
      city: order.shipCity,
      state: order.shipState,
      zip: order.shipZip,
      country: order.shipCountry,
      phone: order.shipPhone,
    },

    delivery: {
      id: order.deliveryId,
      label: order.deliveryLabel,
      estimatedFrom: order.estimatedFrom,
      estimatedTo: order.estimatedTo,
    },

    // Kuzatuv raqami jo'natilgandan keyin paydo bo'ladi — shu paytgacha `null`,
    // toki frontend bo'sh satrni havola qilib ko'rsatmasin.
    tracking: order.trackingNumber
      ? { carrier: order.carrier, number: order.trackingNumber, url: order.trackingUrl }
      : null,

    // To'lov hali ulanmagan: `paidAt` bo'sh bo'lsa "to'lov kutilmoqda".
    // Karta raqami HECH QACHON serverga kelmaydi va saqlanmaydi — bu yerda
    // faqat ko'rsatish uchun brend va oxirgi 4 raqam turadi.
    payment: order.paymentLast4
      ? {
          brand: order.paymentBrand,
          last4: order.paymentLast4,
          name: order.paymentName,
          paidAt: order.paidAt,
        }
      : null,

    returnEligibleUntil: order.returnEligibleUntil,

    /** Bosqich → qachon bo'lgani. Bo'lmagan bosqich kalitda umuman yo'q. */
    timeline: Object.fromEntries(
      order.events.map((e) => [STEP_KEY[e.step], e.at]),
    ) as Partial<Record<StepKey, Date>>,

    items,
    count: items.reduce((sum, i) => sum + i.qty, 0),
    totals: {
      subtotal: toNumber(order.subtotal),
      shipping: toNumber(order.shipping),
      tax: toNumber(order.tax),
      total: toNumber(order.total),
    },
  };
}

export type ShippingInput = {
  firstName: string;
  lastName: string;
  street: string;
  apartment: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone: string;
};

export type PlaceOrderInput = {
  email: string;
  deliveryId: string;
  shipping: ShippingInput;
  saveAddress: boolean;
  payment?: { brand?: string; last4?: string; name?: string };
};

/** "NVA-10482" — frontend shu formatni kutadi. */
const newOrderId = () => `NVA-${randomInt(10_000, 100_000)}`;

async function placeOrder(userId: string, input: PlaceOrderInput, id: string) {
  const option = findDeliveryOption(input.deliveryId);
  const { shipping } = input;

  return prisma.$transaction(async (tx) => {
    const cartItems = await tx.cartItem.findMany({
      where: { userId },
      include: cartInclude,
      orderBy: { createdAt: "desc" },
    });
    if (cartItems.length === 0) throw conflict("Savat bo'sh");

    // ── 1. Har qator hali ham sotuvga yaroqlimi ────────────────────
    // Savatdagi `issue` belgilari ko'rsatish uchun edi; qaror shu yerda,
    // tranzaksiya ichida qayta tekshirib qabul qilinadi.
    for (const item of cartItems) {
      const { product } = item.variant;
      const where = { variantId: item.variantId, name: product.name };

      if (!product.isActive) {
        throw conflict(`${product.name} sotuvda yo'q`, {
          ...where,
          issue: "UNAVAILABLE" satisfies CartIssue,
        });
      }
      if (item.variant.stock <= 0) {
        throw conflict(`${product.name} (${item.variant.color}, ${item.variant.size}) tugagan`, {
          ...where,
          issue: "OUT_OF_STOCK" satisfies CartIssue,
        });
      }
      if (item.qty > item.variant.stock) {
        throw conflict(`${product.name}: zaxirada ${item.variant.stock} dona qoldi`, {
          ...where,
          issue: "QTY_EXCEEDS_STOCK" satisfies CartIssue,
          qty: item.qty,
          stock: item.variant.stock,
        });
      }
    }

    // ── 2. Pul: narx DB'dan, yetkazish serverdagi ro'yxatdan ───────
    const lines = cartItems.map((i) => ({ unitPrice: i.variant.product.price, qty: i.qty }));
    const { subtotal } = computeTotals(lines);
    const totals = computeTotals(lines, shippingFor(option, subtotal));

    // ── 3. Savatni bo'shatish ──────────────────────────────────────
    // Bu ayni paytda ikki marta yuborishdan himoya ham: ikkinchi tranzaksiya
    // shu qatorlarni kutadi, birinchisi commit qilgach 0 ta o'chiradi va
    // bu yerda to'xtaydi — ya'ni bitta savatdan ikkita buyurtma chiqmaydi.
    const cleared = await tx.cartItem.deleteMany({ where: { userId } });
    if (cleared.count !== cartItems.length) {
      throw conflict("Savat shu orada o'zgardi — qaytadan urinib ko'ring");
    }

    // ── 4. Zaxirani kamaytirish ────────────────────────────────────
    // Shartli yangilash: `stock >= qty` shartini DB o'zi tekshiradi, shuning
    // uchun "o'qib ko'rdim, yetarli edi" bilan "kamaytirdim" orasiga boshqa
    // buyurtma tushib ketolmaydi. 0 ta qator yangilansa — kimdir ulgurgan.
    for (const item of cartItems) {
      const { count } = await tx.variant.updateMany({
        where: { id: item.variantId, stock: { gte: item.qty } },
        data: { stock: { decrement: item.qty } },
      });
      if (count !== 1) {
        throw conflict(`${item.variant.product.name} zaxirasi yetmadi`, {
          variantId: item.variantId,
          issue: "OUT_OF_STOCK" satisfies CartIssue,
        });
      }
    }

    // ── 5. Buyurtma + qator nusxalari + birinchi bosqich ───────────
    const placedAt = new Date();
    const estimate = estimateDelivery(option, placedAt);

    const order = await tx.order.create({
      data: {
        id,
        userId,
        subtotal: totals.subtotal,
        shipping: totals.shipping,
        tax: totals.tax,
        total: totals.total,

        email: input.email,
        shipName: `${shipping.firstName} ${shipping.lastName}`.trim(),
        shipStreet: shipping.street,
        shipApartment: shipping.apartment,
        shipCity: shipping.city,
        shipState: shipping.state,
        shipZip: shipping.zip,
        shipCountry: shipping.country,
        shipPhone: shipping.phone,

        deliveryId: option.id,
        deliveryLabel: option.label,
        estimatedFrom: estimate.from,
        estimatedTo: estimate.to,
        returnEligibleUntil: addDays(placedAt, RETURN_WINDOW_DAYS),

        paymentBrand: input.payment?.brand ?? null,
        paymentLast4: input.payment?.last4 ?? null,
        paymentName: input.payment?.name ?? null,
        // paidAt ataylab bo'sh: to'lov provayderi hali ulanmagan.

        placedAt,

        items: {
          create: cartItems.map((item) => ({
            variantId: item.variantId,
            productId: item.variant.product.id,
            name: item.variant.product.name,
            color: item.variant.color,
            size: item.variant.size,
            image: item.variant.product.images[0] ?? "",
            qty: item.qty,
            unitPrice: item.variant.product.price,
          })),
        },

        events: { create: { step: "PLACED", at: placedAt } },
      },
      include: orderInclude,
    });

    // ── 6. Manzilni saqlash (ixtiyoriy) ────────────────────────────
    if (input.saveAddress) {
      const existing = await tx.address.findFirst({
        where: { userId, street: shipping.street, zip: shipping.zip },
        select: { id: true },
      });

      // Bir xil manzilni har buyurtmada qayta yozib, ro'yxatni nusxalarga
      // to'ldirmaymiz.
      if (!existing) {
        const count = await tx.address.count({ where: { userId } });
        await tx.address.create({
          data: {
            userId,
            name: order.shipName,
            street: shipping.street,
            apartment: shipping.apartment,
            city: shipping.city,
            state: shipping.state,
            zip: shipping.zip,
            country: shipping.country,
            phone: shipping.phone,
            isDefault: count === 0,
          },
        });
      }
    }

    return order;
  });
}

/**
 * Buyurtma yaratadi.
 *
 * Id tasodifiy besh raqam bo'lgani uchun to'qnashuv ehtimoli bor. Uni oldindan
 * "band emasmi" deb tekshirish yordam bermaydi (tekshiruv bilan yozuv orasiga
 * boshqa so'rov tushadi) — shuning uchun unique cheklov ishlasin va P2002
 * kelganda yangi id bilan qayta urinamiz.
 */
export async function createOrder(userId: string, input: PlaceOrderInput): Promise<OrderRow> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await placeOrder(userId, input, newOrderId());
    } catch (err) {
      const collision =
        err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
      if (!collision || attempt >= ORDER_ID_ATTEMPTS) throw err;
    }
  }
}
