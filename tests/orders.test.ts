import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import {
  DELIVERY_OPTIONS,
  estimateDelivery,
  findDeliveryOption,
  shippingFor,
} from "../src/lib/delivery.js";
import { serializeOrder, type OrderRow } from "../src/lib/orders.js";
import { AppError } from "../src/lib/errors.js";

const dec = (v: string | number) => new Prisma.Decimal(v);

const standard = findDeliveryOption("standard");
const express = findDeliveryOption("express");
const nextDay = findDeliveryOption("next-day");

describe("yetkazish narxi", () => {
  it("standart usulda chegaradan oshsa bepul", () => {
    expect(shippingFor(standard, dec(150)).toNumber()).toBe(0);
    expect(shippingFor(standard, dec(400)).toNumber()).toBe(0);
  });

  it("standart usulda chegaradan past bo'lsa to'lanadi", () => {
    expect(shippingFor(standard, dec("149.99")).toNumber()).toBe(15);
  });

  it("tezkor usullar chegaradan qat'i nazar to'lanadi", () => {
    // Bepul yetkazish faqat standart usulga tegishli: express ham bepul
    // bo'lsa, tezroq yetkazish tekinga ketardi.
    expect(shippingFor(express, dec(400)).toNumber()).toBe(18);
    expect(shippingFor(nextDay, dec(400)).toNumber()).toBe(28);
  });

  it("noma'lum usul 400 beradi", () => {
    expect(() => findDeliveryOption("teleport")).toThrow(AppError);
    try {
      findDeliveryOption("teleport");
    } catch (err) {
      expect((err as AppError).status).toBe(400);
    }
  });

  it("har bir usulning narxi manfiy emas va kunlari tartibli", () => {
    for (const o of DELIVERY_OPTIONS) {
      expect(o.price.gte(0)).toBe(true);
      expect(o.minDays).toBeLessThanOrEqual(o.maxDays);
    }
  });
});

describe("taxminiy yetkazish sanasi", () => {
  it("buyurtma sanasiga usul kunlarini qo'shadi", () => {
    const placedAt = new Date("2026-12-01T10:00:00Z");
    const { from, to } = estimateDelivery(standard, placedAt);

    expect(from.toISOString().slice(0, 10)).toBe("2026-12-06"); // +5 kun
    expect(to.toISOString().slice(0, 10)).toBe("2026-12-08"); // +7 kun
  });

  it("berilgan sanani o'zgartirmaydi", () => {
    const placedAt = new Date("2026-12-01T10:00:00Z");
    estimateDelivery(nextDay, placedAt);
    expect(placedAt.toISOString()).toBe("2026-12-01T10:00:00.000Z");
  });
});

const placedAt = new Date("2026-11-20T09:00:00Z");

/** Buyurtmaning soxta DB yozuvi — `serializeOrder` toza funksiya. */
function orderRow(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: "NVA-10482",
    userId: "user-1",
    status: "IN_TRANSIT",
    subtotal: dec(416),
    shipping: dec(0),
    tax: dec("33.28"),
    total: dec("449.28"),
    email: "maya@example.com",
    shipName: "Maya Chen",
    shipStreet: "42 Mercer Street",
    shipApartment: "4B",
    shipCity: "New York",
    shipState: "NY",
    shipZip: "10013",
    shipCountry: "United States",
    shipPhone: "(917) 555-0138",
    deliveryId: "standard",
    deliveryLabel: "Standard delivery",
    estimatedFrom: new Date("2026-11-25T09:00:00Z"),
    estimatedTo: new Date("2026-11-27T09:00:00Z"),
    carrier: null,
    trackingNumber: null,
    trackingUrl: null,
    returnEligibleUntil: new Date("2026-12-20T09:00:00Z"),
    paymentBrand: null,
    paymentLast4: null,
    paymentName: null,
    paidAt: null,
    placedAt,
    updatedAt: placedAt,
    items: [
      {
        id: "oi-1",
        orderId: "NVA-10482",
        variantId: "var-1",
        productId: "drape-column-dress",
        name: "Drape Column Dress",
        color: "Espresso",
        size: "M",
        image: "/img/dress.jpg",
        qty: 1,
        unitPrice: dec(248),
      },
      {
        id: "oi-2",
        orderId: "NVA-10482",
        variantId: "var-2",
        productId: "merino-rib-cardigan",
        name: "Merino Rib Cardigan",
        color: "Oatmeal",
        size: "S",
        image: "/img/cardigan.jpg",
        qty: 2,
        unitPrice: dec(84),
      },
    ],
    events: [
      { id: "ev-1", orderId: "NVA-10482", step: "PLACED", at: placedAt, note: null },
      {
        id: "ev-2",
        orderId: "NVA-10482",
        step: "IN_TRANSIT",
        at: new Date("2026-11-22T14:30:00Z"),
        note: null,
      },
    ],
    ...overrides,
  } as OrderRow;
}

describe("serializeOrder", () => {
  it("holatni frontend kalitiga aylantiradi", () => {
    expect(serializeOrder(orderRow()).status).toBe("in-transit");
  });

  it("timeline'da faqat bo'lib o'tgan bosqichlar turadi", () => {
    const { timeline } = serializeOrder(orderRow());

    expect(Object.keys(timeline).sort()).toEqual(["in-transit", "placed"]);
    expect(timeline.placed).toEqual(placedAt);
    // Hali bo'lmagan bosqich kalitda umuman yo'q — `null` emas
    expect("delivered" in timeline).toBe(false);
  });

  it("summani DB ustunlaridan oladi, qayta hisoblamaydi", () => {
    // Mahsulot narxi keyin o'zgarsa ham odam to'lagan summa o'zgarmaydi:
    // bu yerda qatorlar jami 416 ga teng emas, javob esa baribir DB'dagini
    // qaytaradi.
    const order = serializeOrder(orderRow({ subtotal: dec(999), total: dec("1078.92") }));

    expect(order.totals.subtotal).toBe(999);
    expect(order.totals.total).toBe(1078.92);
  });

  it("qator summasi narx × miqdor", () => {
    const { items } = serializeOrder(orderRow());

    expect(items.map((i) => i.lineTotal)).toEqual([248, 168]);
  });

  it("dona sonini qo'shib beradi", () => {
    expect(serializeOrder(orderRow()).count).toBe(3);
  });

  it("kuzatuv raqami yo'q bo'lsa tracking null", () => {
    expect(serializeOrder(orderRow()).tracking).toBeNull();
  });

  it("kuzatuv raqami bo'lsa to'liq qaytaradi", () => {
    const order = serializeOrder(
      orderRow({
        carrier: "UPS Ground",
        trackingNumber: "1Z8W32A90358192044",
        trackingUrl: "https://ups.com/track",
      }),
    );

    expect(order.tracking).toEqual({
      carrier: "UPS Ground",
      number: "1Z8W32A90358192044",
      url: "https://ups.com/track",
    });
  });

  it("to'lov yo'q bo'lsa payment null", () => {
    // To'lov provayderi hali ulanmagan — buyurtma to'lovsiz yaratiladi.
    expect(serializeOrder(orderRow()).payment).toBeNull();
  });

  it("to'lov ma'lumoti bo'lsa faqat brend va oxirgi 4 raqam qaytadi", () => {
    const order = serializeOrder(
      orderRow({ paymentBrand: "Visa", paymentLast4: "4242", paymentName: "Maya Chen" }),
    );

    expect(order.payment).toEqual({
      brand: "Visa",
      last4: "4242",
      name: "Maya Chen",
      paidAt: null,
    });
    // Butun javobda karta raqamiga o'xshash narsa bo'lmasligi kerak
    expect(JSON.stringify(order)).not.toMatch(/\d{13,19}/);
  });

  it("manzilni buyurtma paytidagi nusxadan yig'adi", () => {
    expect(serializeOrder(orderRow()).address).toEqual({
      name: "Maya Chen",
      street: "42 Mercer Street",
      apartment: "4B",
      city: "New York",
      state: "NY",
      zip: "10013",
      country: "United States",
      phone: "(917) 555-0138",
    });
  });
});
