import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { requireUser } from "../middleware/auth.js";
import { parseParams, parseQuery, validateBody } from "../middleware/validate.js";
import { notFound } from "../lib/errors.js";
import {
  DELIVERY_IDS,
  DELIVERY_OPTIONS,
  FREE_SHIPPING_THRESHOLD,
  serializeDeliveryOption,
} from "../lib/delivery.js";
import { createOrder, orderInclude, serializeOrder } from "../lib/orders.js";

export const ordersRouter = Router();

/**
 * GET /api/delivery-options — ommaviy.
 *
 * Checkout sahifasi ro'yxatni shu yerdan oladi. Narxni mijoz yubormaydi:
 * buyurtmada faqat `deliveryId` ketadi, qolganini server biladi.
 */
ordersRouter.get("/delivery-options", (_req, res) => {
  res.json({
    options: DELIVERY_OPTIONS.map(serializeDeliveryOption),
    freeShippingThreshold: FREE_SHIPPING_THRESHOLD.toNumber(),
  });
});

const shippingSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  street: z.string().trim().min(1).max(200),
  apartment: z.string().trim().max(60).default(""),
  city: z.string().trim().min(1).max(100),
  state: z.string().trim().min(1).max(100),
  zip: z.string().trim().min(3).max(20),
  country: z.string().trim().min(1).max(100).default("United States"),
  phone: z.string().trim().max(40).default(""),
});

/**
 * To'lov — faqat KO'RSATISH uchun.
 *
 * Karta raqami, muddati va CVC serverga umuman kelmaydi: ularni frontend
 * tekshiradi va tashlab yuboradi. `last4` aynan to'rt raqam bo'lishi shart —
 * shart kengroq bo'lsa, to'liq karta raqamini shu maydonga tiqib yuborish
 * mumkin bo'lib qolardi.
 */
const paymentSchema = z.object({
  brand: z.string().trim().min(1).max(30).optional(),
  last4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "last4 aynan to'rt raqam bo'lishi kerak")
    .optional(),
  name: z.string().trim().max(120).optional(),
});

const placeOrderSchema = z.object({
  email: z.email().max(200),
  deliveryId: z.enum(DELIVERY_IDS),
  shipping: shippingSchema,
  saveAddress: z.boolean().default(false),
  payment: paymentSchema.optional(),
});

/**
 * POST /api/orders — checkout.
 *
 * Mijoz summa yubormaydi. Narx DB'dagi mahsulotdan, yetkazish puli serverdagi
 * ro'yxatdan olinadi; savat, zaxira va buyurtma bitta tranzaksiyada
 * o'zgaradi. Javobda butun buyurtma qaytadi — "Order placed" ekrani uchun
 * qo'shimcha so'rov kerak emas.
 */
ordersRouter.post("/orders", requireUser, validateBody(placeOrderSchema), async (req, res) => {
  const input = req.body as z.infer<typeof placeOrderSchema>;
  const order = await createOrder(req.user!.id, input);
  res.status(201).json({ order: serializeOrder(order) });
});

const listQuery = z.object({
  page: z.coerce.number().int().positive().max(10_000).default(1),
  limit: z.coerce.number().int().positive().max(50).default(10),
});

/** GET /api/orders — buyurtmalar tarixi, yangisi yuqorida. */
ordersRouter.get("/orders", requireUser, async (req, res) => {
  const { page, limit } = parseQuery(req, listQuery);
  const where = { userId: req.user!.id };

  const [total, rows] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { placedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: orderInclude,
    }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  res.json({
    orders: rows.map(serializeOrder),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  });
});

const idParam = z.object({ id: z.string().trim().min(1).max(40) });

/**
 * GET /api/orders/:id — bitta buyurtma.
 *
 * `userId` shartda turibdi: boshqa odamning buyurtmasi "ruxsat yo'q" emas,
 * "topilmadi" bo'ladi — aks holda id'larni terib, qaysi buyurtma mavjudligini
 * bilib olish mumkin edi.
 */
ordersRouter.get("/orders/:id", requireUser, async (req, res) => {
  const { id } = parseParams(req, idParam);

  const order = await prisma.order.findFirst({
    where: { id, userId: req.user!.id },
    include: orderInclude,
  });
  if (!order) throw notFound("Buyurtma topilmadi");

  res.json({ order: serializeOrder(order) });
});
