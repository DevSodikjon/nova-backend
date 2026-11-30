import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireUser } from "../middleware/auth.js";
import { parseParams, validateBody } from "../middleware/validate.js";
import { notFound } from "../lib/errors.js";
import { serializeProduct, variantOrder } from "../lib/catalog.js";

export const wishlistRouter = Router();

wishlistRouter.use(requireUser);

const productIdSchema = z.string().trim().min(1).max(120);

/**
 * Saqlanganlar ro'yxati.
 *
 * `items` — to'liq mahsulot (wishlist sahifasi karta ko'rsatishi uchun),
 * `ids` — faqat slug'lar (har kartadagi yurakcha holati uchun; frontend'da
 * wishlist `string[]` edi, shu format saqlanadi).
 *
 * Sotuvdan chiqarilgan mahsulot javobga tushmaydi, lekin yozuv DB'da qoladi:
 * mahsulot qaytsa, odamning saqlagani ham qaytadi.
 */
async function loadWishlist(userId: string) {
  const rows = await prisma.wishlistItem.findMany({
    where: { userId, product: { isActive: true } },
    orderBy: { createdAt: "desc" },
    include: { product: { include: { variants: { orderBy: variantOrder } } } },
  });

  return {
    items: rows.map((row) => ({
      ...serializeProduct(row.product),
      addedAt: row.createdAt,
    })),
    ids: rows.map((row) => row.productId),
    count: rows.length,
  };
}

/** GET /api/wishlist */
wishlistRouter.get("/", async (req, res) => {
  res.json({ wishlist: await loadWishlist(req.user!.id) });
});

/**
 * POST /api/wishlist — qo'shish.
 *
 * Ikki marta bosilsa xato bermaydi (`upsert`): yurakchani ikki marta bosish —
 * tarmoq sekin bo'lganda oddiy hol, buning uchun 409 ko'rsatish ortiqcha.
 * O'chirish uchun alohida DELETE bor; "toggle" qarorini frontend o'zi
 * qabul qiladi, chunki `ids` unda allaqachon bor.
 */
wishlistRouter.post("/", validateBody(z.object({ productId: productIdSchema })), async (req, res) => {
  const userId = req.user!.id;
  const { productId } = req.body as { productId: string };

  const product = await prisma.product.findFirst({
    where: { id: productId, isActive: true },
    select: { id: true },
  });
  if (!product) throw notFound("Mahsulot topilmadi");

  await prisma.wishlistItem.upsert({
    where: { userId_productId: { userId, productId } },
    create: { userId, productId },
    update: {},
  });

  res.status(201).json({ wishlist: await loadWishlist(userId) });
});

/** DELETE /api/wishlist/:productId */
wishlistRouter.delete("/:productId", async (req, res) => {
  const userId = req.user!.id;
  const { productId } = parseParams(req, z.object({ productId: productIdSchema }));

  const { count } = await prisma.wishlistItem.deleteMany({ where: { userId, productId } });
  if (count === 0) throw notFound("Saqlanganlar ro'yxatida bunday mahsulot yo'q");

  res.json({ wishlist: await loadWishlist(userId) });
});

/**
 * POST /api/wishlist/merge — localStorage'dagi ro'yxatni ko'chirish.
 *
 * Savat merge'idan farqli: bu yerda miqdor ham, zaxira ham yo'q, shuning uchun
 * bitta `createMany` yetadi. `skipDuplicates` — ikki marta chaqirilsa ham
 * xato bermasligi uchun.
 */
wishlistRouter.post(
  "/merge",
  validateBody(z.object({ productIds: z.array(productIdSchema).max(200) })),
  async (req, res) => {
    const userId = req.user!.id;
    const { productIds } = req.body as { productIds: string[] };

    // Mavjud bo'lmagan slug'ni yozishga urinsak foreign key xatosi bo'ladi,
    // shuning uchun avval filtrlanadi
    const existing = await prisma.product.findMany({
      where: { id: { in: productIds }, isActive: true },
      select: { id: true },
    });

    const valid = existing.map((p) => p.id);
    const { count } = await prisma.wishlistItem.createMany({
      data: valid.map((productId) => ({ userId, productId })),
      skipDuplicates: true,
    });

    res.json({
      wishlist: await loadWishlist(userId),
      merged: count,
      skipped: productIds.filter((id) => !valid.includes(id)),
    });
  },
);
