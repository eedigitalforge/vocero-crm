import { describe, expect, it } from "vitest";
import { diasDelMes, proyectar, resumirConsumo } from "@/server/whatsapp/consumo";

describe("Kora — consumo de WhatsApp", () => {
  it("separa respuestas, anuncios, plantillas y lo cobrado", () => {
    const r = resumirConsumo(
      [
        { phone_number: "50212345678", pricing_category: "SERVICE", pricing_type: "FREE_CUSTOMER_SERVICE", volume: 14 },
        { phone_number: "50212345678", pricing_category: "SERVICE", pricing_type: "FREE_ENTRY_POINT", volume: 5 },
        { phone_number: "50212345678", pricing_category: "SERVICE", pricing_type: "REGULAR", volume: 3, cost: 0.0339 },
        { phone_number: "50212345678", pricing_category: "UTILITY", pricing_type: "REGULAR", volume: 2, cost: 0.0226 },
      ],
      "+502 1234 5678"
    );
    expect(r).toEqual({ servicio: 17, anuncios: 5, plantillas: 2, pagados: 5, costo: 0.06 });
  });

  it("cuenta solo el número del negocio cuando la cuenta tiene varios", () => {
    const r = resumirConsumo(
      [
        { phone_number: "50212345678", pricing_category: "SERVICE", pricing_type: "FREE_CUSTOMER_SERVICE", volume: 10 },
        { phone_number: "50299999999", pricing_category: "SERVICE", pricing_type: "FREE_CUSTOMER_SERVICE", volume: 40 },
      ],
      "+502 1234 5678"
    );
    expect(r.servicio).toBe(10);
  });

  it("si el número no aparece en los datos, cuenta todo", () => {
    const r = resumirConsumo(
      [{ pricing_category: "SERVICE", pricing_type: "FREE_CUSTOMER_SERVICE", volume: 8 }],
      "+502 1234 5678"
    );
    expect(r.servicio).toBe(8);
  });

  it("proyecta el mes al ritmo actual", () => {
    expect(diasDelMes("2026-11-27")).toBe(30);
    expect(diasDelMes("2027-02-03")).toBe(28);
    expect(proyectar(63, 27, 30)).toBe(70);
    expect(proyectar(0, 1, 31)).toBe(0);
  });
});
