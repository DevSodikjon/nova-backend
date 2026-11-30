import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { MAX_QTY_PER_LINE, buildCart, type CartItemRow } from "../src/lib/cart.js";

type Options = {
  qty?: number;
  stock?: number;
  price?: string | number;
  isActive?: boolean;
};

/** Savat qatorining soxta DB yozuvi — `buildCart` toza funksiya, DB kerak emas. */
function row(id: string, { qty = 1, stock = 10, price = 100, isActive = true }: Options = {}): CartItemRow {
  const now = new Date("2026-11-30T10:00:00Z");
  return {
    id: `cart-${id}`,
    userId: "user-1",
    variantId: `var-${id}`,
    qty,
    createdAt: now,
    updatedAt: now,
    variant: {
      id: `var-${id}`,
      productId: `prod-${id}`,
      color: "Navy",
      colorHex: "#1b2a4a",
      size: "M",
      stock,
      product: {
        id: `prod-${id}`,
        name: `Mahsulot ${id}`,
        category: "Dresses · New season",
        categoryName: "Dresses",
        price: new Prisma.Decimal(price),
        images: [`/img/${id}.jpg`, "/img/other.jpg"],
        alt: "alt matn",
        isActive,
      },
    },
  };
}

describe("buildCart", () => {
  it("qatorlarni va serverda hisoblangan summani qaytaradi", () => {
    const cart = buildCart([row("a", { qty: 2, price: 248 }), row("b", { price: 38 })]);

    expect(cart.count).toBe(3);
    expect(cart.items[0]!.lineTotal).toBe(496);
    expect(cart.items[0]!.unitPrice).toBe(248);
    expect(cart.totals.subtotal).toBe(534);
    expect(cart.totals.tax).toBe(42.72);
    expect(cart.totals.total).toBe(576.72);
    expect(cart.checkoutReady).toBe(true);
    expect(cart.issues).toEqual([]);
  });

  it("birinchi rasmni ko'rsatish uchun ajratib beradi", () => {
    const cart = buildCart([row("a")]);
    expect(cart.items[0]!.image).toBe("/img/a.jpg");
  });

  it("bo'sh savat checkout'ga tayyor emas", () => {
    const cart = buildCart([]);

    expect(cart.count).toBe(0);
    expect(cart.totals.total).toBe(0);
    expect(cart.checkoutReady).toBe(false);
  });

  it("tugagan variantni belgilaydi", () => {
    const cart = buildCart([row("a", { stock: 0 })]);

    expect(cart.items[0]!.issue).toBe("OUT_OF_STOCK");
    expect(cart.checkoutReady).toBe(false);
    expect(cart.issues).toHaveLength(1);
  });

  it("zaxira kamayib qolgan qatorni belgilaydi", () => {
    const cart = buildCart([row("a", { qty: 5, stock: 2 })]);

    expect(cart.items[0]!.issue).toBe("QTY_EXCEEDS_STOCK");
    expect(cart.issues[0]).toMatchObject({ qty: 5, stock: 2 });
  });

  it("sotuvdan chiqarilgan mahsulotni belgilaydi", () => {
    const cart = buildCart([row("a", { isActive: false, stock: 0 })]);

    // isActive tekshiruvi birinchi: "sotuvda yo'q" sababi aniqroq
    expect(cart.items[0]!.issue).toBe("UNAVAILABLE");
  });

  it("muammoli qator ham summaga kiradi", () => {
    // Qoida bitta: savatdagi hamma narsa qo'shiladi. Muammolar checkout'ni
    // to'xtatadi, lekin ko'rsatilgan summani jimgina o'zgartirmaydi.
    const cart = buildCart([row("a", { qty: 2, price: 100, stock: 1 })]);

    expect(cart.totals.subtotal).toBe(200);
    expect(cart.checkoutReady).toBe(false);
  });

  it("maxQty zaxira va qator chegarasining kichigi bo'ladi", () => {
    expect(buildCart([row("a", { stock: 3 })]).items[0]!.maxQty).toBe(3);
    expect(buildCart([row("a", { stock: 500 })]).items[0]!.maxQty).toBe(MAX_QTY_PER_LINE);
  });
});
