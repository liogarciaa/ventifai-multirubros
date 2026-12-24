export type DepositType = "none" | "fixed" | "percentage";

export function calculateDepositAmount(
  price: number,
  type: DepositType,
  value: number,
) {
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(value) || value < 0) {
    throw new Error("La configuración de la seña no es válida.");
  }
  if (type === "none" || value === 0) return 0;
  if (type === "fixed") {
    if (value > price) {
      throw new Error("La seña fija no puede superar el precio del servicio.");
    }
    return value;
  }
  if (type === "percentage") {
    if (value > 100) {
      throw new Error("El porcentaje de la seña no puede superar el 100%.");
    }
    return Math.round((price * value + Number.EPSILON) * 100) / 100;
  }
  throw new Error("El tipo de seña no es válido.");
}
