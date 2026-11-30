import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  FREE_SHIPPING_THRESHOLD,
  SHIPPING_FEE,
  computeTotals,
  serializeTotals,
} from "../src/lib/pricing.js";

const d = (v: string | number) => new Prisma.Decimal(v);
const line = (price: string | number, qty: number) => ({ unitPrice: d(price), qty });

describe("computeTotals", () => {
  it("Figma'dagi misolni takrorlaydi: $534 → 8% soliq $42.72", () => {
    const t = computeTotals([line(248, 1), line(286, 1)]);

    expect(t.subtotal.toString()).toBe("534");
    expect(t.tax.toString()).toBe("42.72");
    // 150 dan oshgani uchun yetkazish bepul
    expect(t.shipping.toString()).toBe("0");
    expect(t.total.toString()).toBe("576.72");
  });

  it("chegaradan past bo'lsa yetkazish puli qo'shiladi", () => {
    const t = computeTotals([line(120, 1)]);

    expect(t.shipping.toString()).toBe(SHIPPING_FEE.toString());
    // 120 + 15 + 9.6
    expect(t.total.toString()).toBe("144.6");
  });

  it("aynan chegaraga teng bo'lsa bepul (gte, gt emas)", () => {
    const t = computeTotals([line(FREE_SHIPPING_THRESHOLD.toString(), 1)]);
    expect(t.shipping.toString()).toBe("0");
  });

  it("bo'sh savatda yetkazish puli ham 0 bo'ladi", () => {
    const t = computeTotals([]);

    expect(t.subtotal.toString()).toBe("0");
    // Frontend'da bu $15 ko'rsatardi, chunki 0 < 150
    expect(t.shipping.toString()).toBe("0");
    expect(t.total.toString()).toBe("0");
  });

  it("qism-qism qo'shilganda tiyin yo'qolmaydi (Float muammosi)", () => {
    const t = computeTotals([line("0.1", 1), line("0.2", 1)]);

    // Float bilan bu 0.30000000000000004 bo'lardi
    expect(t.subtotal.toString()).toBe("0.3");
  });

  it("soliq tiyinga yaxlitlanadi va jami mos keladi", () => {
    const t = computeTotals([line("33.33", 3)]);

    expect(t.subtotal.toString()).toBe("99.99");
    // 99.99 × 0.08 = 7.9992 → 8.00
    expect(t.tax.toString()).toBe("8");
    // subtotal + shipping + tax === total bo'lishi SHART, aks holda
    // chekdagi raqamlar qo'shilmaydi
    expect(t.subtotal.add(t.shipping).add(t.tax).toString()).toBe(t.total.toString());
    expect(t.total.toString()).toBe("122.99");
  });

  it("yetkazish usuli tanlanganda standart qoidani almashtiradi", () => {
    const t = computeTotals([line(500, 1)], d(25));

    // 500 bepul yetkazish chegarasidan yuqori, lekin "express" tanlangan
    expect(t.shipping.toString()).toBe("25");
    expect(t.total.toString()).toBe("565");
  });
});

describe("serializeTotals", () => {
  it("bepul yetkazishgacha qolgan summani aytadi", () => {
    const out = serializeTotals(computeTotals([line(100, 1)]));

    expect(out.subtotal).toBe(100);
    expect(out.amountToFreeShipping).toBe(50);
    expect(out.freeShippingThreshold).toBe(150);
  });

  it("chegaradan oshganda qolgan summa manfiy bo'lmaydi", () => {
    const out = serializeTotals(computeTotals([line(400, 1)]));
    expect(out.amountToFreeShipping).toBe(0);
  });
});
