import type { Prisma as PrismaTypes } from "@prisma/client";
import { prisma, toNumber } from "./prisma.js";
import { computeTotals, lineTotal, serializeTotals } from "./pricing.js";
import { conflict, notFound } from "./errors.js";

/** Bir qatorda maksimal miqdor. Zaxira ko'p bo'lsa ham shu chegara ishlaydi. */
export const MAX_QTY_PER_LINE = 99;

/**
 * Savat qatorini ko'rsatish uchun variant + mahsulot ham kerak.
 * `select` bilan faqat kerakli maydonlar olinadi: `description`/`details` savat
 * sahifasida ishlatilmaydi, ularni har so'rovda tortib yurishning ma'nosi yo'q.
 */
export const cartInclude = {
  variant: {
    include: {
      product: {
        select: {
          id: true,
          name: true,
          category: true,
          categoryName: true,
          price: true,
          images: true,
          alt: true,
          isActive: true,
        },
      },
    },
  },
} satisfies PrismaTypes.CartItemInclude;

export type CartItemRow = PrismaTypes.CartItemGetPayload<{ include: typeof cartInclude }>;

/**
 * Qator bilan nima muammo borligi.
 *
 * Savatga qo'shilgan paytda hammasi joyida bo'lgan, lekin orada mahsulot
 * sotuvdan chiqishi yoki zaxira kamayishi mumkin. Shuning uchun muammo
 * qatorni O'CHIRMAYDI — foydalanuvchi o'zi ko'rib qaror qilsin — lekin
 * checkout'ni to'xtatadi.
 */
export type CartIssue = "UNAVAILABLE" | "OUT_OF_STOCK" | "QTY_EXCEEDS_STOCK";

function issueOf(item: CartItemRow): CartIssue | null {
  if (!item.variant.product.isActive) return "UNAVAILABLE";
  if (item.variant.stock <= 0) return "OUT_OF_STOCK";
  if (item.qty > item.variant.stock) return "QTY_EXCEEDS_STOCK";
  return null;
}

export function serializeCartLine(item: CartItemRow) {
  const { variant } = item;
  const { product } = variant;

  return {
    // Savat qatorining kaliti — variant. Frontend oldin (productId, color, size)
    // uchligini kalit sifatida ishlatardi; variantId bitta qiymat va DB'da unique.
    variantId: variant.id,
    productId: product.id,
    name: product.name,
    category: product.category,
    categoryName: product.categoryName,
    image: product.images[0] ?? "",
    alt: product.alt,
    color: variant.color,
    colorHex: variant.colorHex,
    size: variant.size,
    qty: item.qty,
    unitPrice: toNumber(product.price),
    lineTotal: lineTotal({ unitPrice: product.price, qty: item.qty }).toNumber(),
    stock: variant.stock,
    // Miqdor tanlagichi (+ tugmasi) qayerda to'xtashini bilishi uchun
    maxQty: Math.min(variant.stock, MAX_QTY_PER_LINE),
    issue: issueOf(item),
    addedAt: item.createdAt,
  };
}

/**
 * Savat javobi: qatorlar + serverda hisoblangan summa.
 *
 * Summa HAMMA qatorni qo'shadi — "savatimda nima bor" degan savolning rost
 * javobi shu. Sotib bo'lmaydigan qatorlar `issues` da aytiladi va
 * `checkoutReady: false` qiladi; checkout ularni tranzaksiya ichida qayta
 * tekshiradi.
 */
export function buildCart(items: CartItemRow[]) {
  const lines = items.map(serializeCartLine);
  const totals = computeTotals(
    items.map((i) => ({ unitPrice: i.variant.product.price, qty: i.qty })),
  );

  const issues = lines
    .filter((l) => l.issue !== null)
    .map((l) => ({
      variantId: l.variantId,
      name: l.name,
      issue: l.issue,
      qty: l.qty,
      stock: l.stock,
    }));

  return {
    items: lines,
    count: lines.reduce((sum, l) => sum + l.qty, 0),
    totals: serializeTotals(totals),
    issues,
    checkoutReady: lines.length > 0 && issues.length === 0,
  };
}

type DbClient = PrismaTypes.TransactionClient;

export async function loadCart(userId: string, db: DbClient = prisma) {
  const items = await db.cartItem.findMany({
    where: { userId },
    include: cartInclude,
    // Oxirgi qo'shilgani yuqorida — frontend'dagi tartib shunday edi
    orderBy: { createdAt: "desc" },
  });
  return buildCart(items);
}

/**
 * Variantga ishora qilishning ikki yo'li.
 *
 * `variantId` — asosiy yo'l (katalog javobida har variantning id'si bor).
 * `productId + color + size` — frontend'ning hozirgi savat formati; shu bilan
 * localStorage'dagi eski savatni ham ko'chirib bo'ladi.
 */
export type VariantRef =
  | { variantId: string }
  | { productId: string; color: string; size: string };

async function findVariant(db: DbClient, ref: VariantRef) {
  const where: PrismaTypes.VariantWhereInput =
    "variantId" in ref
      ? { id: ref.variantId }
      : {
          productId: ref.productId,
          color: { equals: ref.color, mode: "insensitive" },
          size: { equals: ref.size, mode: "insensitive" },
        };

  return db.variant.findFirst({
    where,
    include: { product: { select: { isActive: true, name: true } } },
  });
}

export type CartWriteResult = {
  variantId: string;
  qty: number;
  /** Zaxira yoki chegara tufayli so'ralgandan kam berildi */
  adjusted: boolean;
  requestedQty: number;
  stock: number;
};

/**
 * Savatga qo'shadi. Qator allaqachon bo'lsa miqdor QO'SHILADI
 * (frontend'dagi `addToCart` xatti-harakati shunday).
 *
 * Zaxiradan oshsa xato qaytarmaydi, zaxiraga tenglashtiradi va `adjusted: true`
 * deydi: "3 ta qo'shaman" degan odamga 2 ta qolganini aytish, savatini bo'sh
 * qoldirishdan foydali. Umuman qolmagan bo'lsa — 409.
 *
 * Tranzaksiya kerak, chunki "borini o'qib, ustiga qo'shib, chegaraga solish"
 * uch qadam: oraga ikkinchi so'rov tushsa chegara buzilib ketardi.
 */
export function addToCart(userId: string, ref: VariantRef, qty: number) {
  return prisma.$transaction(async (tx) => {
    const variant = await findVariant(tx, ref);
    if (!variant) throw notFound("Bunday variant topilmadi");
    if (!variant.product.isActive) throw conflict(`${variant.product.name} sotuvda yo'q`);
    if (variant.stock <= 0) {
      throw conflict(`${variant.product.name} (${variant.color}, ${variant.size}) tugagan`, {
        issue: "OUT_OF_STOCK" satisfies CartIssue,
        variantId: variant.id,
      });
    }

    const existing = await tx.cartItem.findUnique({
      where: { userId_variantId: { userId, variantId: variant.id } },
      select: { qty: true },
    });

    const requestedQty = (existing?.qty ?? 0) + qty;
    const finalQty = Math.min(requestedQty, variant.stock, MAX_QTY_PER_LINE);

    await tx.cartItem.upsert({
      where: { userId_variantId: { userId, variantId: variant.id } },
      create: { userId, variantId: variant.id, qty: finalQty },
      update: { qty: finalQty },
    });

    return {
      variantId: variant.id,
      qty: finalQty,
      adjusted: finalQty < requestedQty,
      requestedQty,
      stock: variant.stock,
    } satisfies CartWriteResult;
  });
}

/** Miqdorni belgilaydi (qo'shmaydi). O'chirish uchun DELETE ishlatiladi. */
export function setCartQty(userId: string, variantId: string, qty: number) {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.cartItem.findUnique({
      where: { userId_variantId: { userId, variantId } },
      select: { variant: { select: { stock: true, product: { select: { name: true } } } } },
    });
    if (!existing) throw notFound("Savatda bunday qator yo'q");

    const { stock } = existing.variant;
    if (stock <= 0) {
      throw conflict(`${existing.variant.product.name} tugagan`, {
        issue: "OUT_OF_STOCK" satisfies CartIssue,
        variantId,
      });
    }

    const finalQty = Math.min(qty, stock, MAX_QTY_PER_LINE);
    await tx.cartItem.update({
      where: { userId_variantId: { userId, variantId } },
      data: { qty: finalQty },
    });

    return {
      variantId,
      qty: finalQty,
      adjusted: finalQty < qty,
      requestedQty: qty,
      stock,
    } satisfies CartWriteResult;
  });
}
