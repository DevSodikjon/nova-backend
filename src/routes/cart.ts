import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireUser } from "../middleware/auth.js";
import { parseParams, validateBody } from "../middleware/validate.js";
import { AppError, notFound } from "../lib/errors.js";
import {
  MAX_QTY_PER_LINE,
  addToCart,
  loadCart,
  setCartQty,
  type VariantRef,
} from "../lib/cart.js";

export const cartRouter = Router();

// Savat har doim egasiga tegishli: anonim savat yo'q.
// Frontend mehmon savatini localStorage'da saqlab, login'dan keyin
// POST /api/cart/merge bilan ko'chiradi.
cartRouter.use(requireUser);

const qty = z.coerce.number().int().positive().max(MAX_QTY_PER_LINE);

/** Variantga ishora: id bilan yoki (mahsulot + rang + o'lcham) bilan. */
const variantRefSchema = z.union(
  [
    z.object({ variantId: z.string().trim().min(1).max(60) }),
    z.object({
      productId: z.string().trim().min(1).max(120),
      color: z.string().trim().min(1).max(40),
      size: z.string().trim().min(1).max(20),
    }),
  ],
  // Union xatosi standart holatda shunchaki "Invalid input" deydi va qaysi
  // maydon kerakligini aytmaydi
  { error: "variantId, yoki productId + color + size yuborilishi kerak" },
);

const addItemSchema = z.intersection(variantRefSchema, z.object({ qty: qty.default(1) }));

const variantIdParam = z.object({ variantId: z.string().trim().min(1).max(60) });

/** GET /api/cart — qatorlar + serverda hisoblangan summa. */
cartRouter.get("/", async (req, res) => {
  res.json({ cart: await loadCart(req.user!.id) });
});

/**
 * POST /api/cart — savatga qo'shish (mavjud qatorga miqdor qo'shiladi).
 *
 * Javobda butun savat qaytadi: frontend o'z holatini qaytadan hisoblamasin,
 * serverdagi haqiqatni olsin. Mobil ulanishda ikki tab ochilsa yoki so'rov
 * yo'qolsa, qisman javob bilan holat bir-biridan ajrab ketardi.
 */
cartRouter.post("/", validateBody(addItemSchema), async (req, res) => {
  const { qty: requested, ...ref } = req.body as VariantRef & { qty: number };
  const result = await addToCart(req.user!.id, ref, requested);
  res.status(201).json({ cart: await loadCart(req.user!.id), result });
});

/** PATCH /api/cart/:variantId — miqdorni belgilash (qo'shmaydi). */
cartRouter.patch("/:variantId", validateBody(z.object({ qty })), async (req, res) => {
  const { variantId } = parseParams(req, variantIdParam);
  const result = await setCartQty(req.user!.id, variantId, req.body.qty);
  res.json({ cart: await loadCart(req.user!.id), result });
});

/** DELETE /api/cart/:variantId — bitta qatorni olib tashlash. */
cartRouter.delete("/:variantId", async (req, res) => {
  const { variantId } = parseParams(req, variantIdParam);
  const userId = req.user!.id;

  // deleteMany: yo'q qatorni o'chirishga urinish Prisma'da P2025 beradi,
  // bu yerda esa "topilmadi" deyish aniqroq.
  const { count } = await prisma.cartItem.deleteMany({ where: { userId, variantId } });
  if (count === 0) throw notFound("Savatda bunday qator yo'q");

  res.json({ cart: await loadCart(userId) });
});

/** DELETE /api/cart — savatni bo'shatish. */
cartRouter.delete("/", async (req, res) => {
  const userId = req.user!.id;
  await prisma.cartItem.deleteMany({ where: { userId } });
  res.json({ cart: await loadCart(userId) });
});

const mergeSchema = z.object({
  // 100 ta qator — localStorage savati uchun ortig'i bilan yetadi
  items: z.array(addItemSchema).max(100),
});

/**
 * POST /api/cart/merge — localStorage'dagi savatni DB'ga ko'chirish.
 *
 * Login'dan keyin bir marta chaqiriladi. Qatorlar BIRMA-BIR qo'shiladi va
 * yaroqsizlari (o'chirilgan mahsulot, tugagan variant) butun so'rovni
 * yiqitmaydi — `skipped` da nima o'tmaganini aytadi. Hammasi yoki hechnarsa
 * qoidasi bu yerda noto'g'ri bo'lardi: bitta eski mahsulot tufayli odam
 * savatining qolganini yo'qotishi kerak emas.
 */
cartRouter.post("/merge", validateBody(mergeSchema), async (req, res) => {
  const userId = req.user!.id;
  const { items } = req.body as z.infer<typeof mergeSchema>;

  const skipped: Array<{ ref: unknown; reason: string; code: string }> = [];
  let merged = 0;

  for (const item of items) {
    const { qty: requested, ...ref } = item as VariantRef & { qty: number };
    try {
      await addToCart(userId, ref, requested);
      merged += 1;
    } catch (err) {
      // Kutilmagan xato (DB uzilishi kabi) yuqoriga ketadi — uni yashirish
      // "savat ko'chdi" degan yolg'on javobga olib kelardi.
      if (!(err instanceof AppError)) throw err;
      skipped.push({ ref, reason: err.message, code: err.code });
    }
  }

  res.json({ cart: await loadCart(userId), merged, skipped });
});
