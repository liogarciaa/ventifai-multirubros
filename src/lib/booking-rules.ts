export type BookingOrigin = "web" | "manual";
export type AppointmentBusinessStatus =
  | "pendiente_pago"
  | "confirmado"
  | "conflicto_revision";

export type BookingCreationRules = {
  origen: BookingOrigin;
  requiere_senia: boolean;
  cliente_whatsapp?: string | null;
  minutos_vencimiento?: number;
};

export type InitialAppointmentState = {
  status: "pendiente_pago" | "confirmado";
  expires_at: string | null;
};

/**
 * Determines the initial payment state for a new appointment. A web booking
 * requiring a deposit is held temporarily; manual bookings are confirmed.
 */
export function validateBookingCreation(
  booking: BookingCreationRules,
  now: Date,
): InitialAppointmentState {
  if (booking.origen !== "web" && booking.origen !== "manual") {
    throw new TypeError("origen must be 'web' or 'manual'.");
  }
  if (
    booking.origen === "web" &&
    (booking.cliente_whatsapp == null ||
      booking.cliente_whatsapp.trim().length === 0)
  ) {
    throw new TypeError("cliente_whatsapp is required for web bookings.");
  }
  if (
    booking.cliente_whatsapp != null &&
    booking.cliente_whatsapp.trim().length === 0
  ) {
    throw new TypeError("cliente_whatsapp must be null or a non-empty string.");
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new RangeError("now must be a valid Date.");
  }

  const expirationMinutes = booking.minutos_vencimiento ?? 15;
  if (!Number.isInteger(expirationMinutes) || expirationMinutes <= 0) {
    throw new RangeError("minutos_vencimiento must be a positive integer.");
  }

  if (booking.origen === "web" && booking.requiere_senia) {
    return {
      status: "pendiente_pago",
      expires_at: new Date(now.getTime() + expirationMinutes * 60_000).toISOString(),
    };
  }
  return { status: "confirmado", expires_at: null };
}

export type PaymentWebhookAppointment = {
  status: string;
  expires_at: Date | string | null;
};

export type LatePaymentDecision = {
  status: "confirmado" | "conflicto_revision";
  action: "confirm" | "review_and_refund";
  reason: "paid_before_expiry" | "late_slot_available" | "late_slot_unavailable";
};

/**
 * Confirms timely payments. A late payment can still be confirmed if the slot
 * remains free; otherwise it is flagged for review and refund.
 */
export function handleLatePaymentWebhook(
  appointment: PaymentWebhookAppointment,
  isSlotStillFree: boolean,
  now: Date,
): LatePaymentDecision {
  if (appointment.status !== "pendiente_pago") {
    throw new TypeError("Only a pending-payment appointment can be processed.");
  }
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new RangeError("now must be a valid Date.");
  }
  if (appointment.expires_at == null) {
    throw new RangeError("A pending appointment must have expires_at.");
  }
  const expiresAt =
    appointment.expires_at instanceof Date
      ? appointment.expires_at.getTime()
      : Date.parse(appointment.expires_at);
  if (!Number.isFinite(expiresAt)) {
    throw new RangeError("expires_at must be a valid date.");
  }

  if (now.getTime() <= expiresAt) {
    return {
      status: "confirmado",
      action: "confirm",
      reason: "paid_before_expiry",
    };
  }
  if (isSlotStillFree) {
    return {
      status: "confirmado",
      action: "confirm",
      reason: "late_slot_available",
    };
  }
  return {
    status: "conflicto_revision",
    action: "review_and_refund",
    reason: "late_slot_unavailable",
  };
}

/**
 * Normalizes an Argentine phone number to the digits expected by wa.me
 * (549 + ten-digit national number). Invalid or ambiguous input throws rather
 * than producing a broken WhatsApp link.
 */
export function normalizeArgentinePhone(phone: string): string {
  if (typeof phone !== "string") {
    throw new TypeError("phone must be a string.");
  }

  let digits = phone.replace(/\D/g, "");
  if (digits.startsWith("549")) {
    digits = digits.slice(3);
  } else if (digits.startsWith("54")) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/^0/, "");

  if (digits.length === 12) {
    const mobilePrefixPositions = [2, 3, 4].filter(
      (position) => digits.slice(position, position + 2) === "15",
    );
    if (mobilePrefixPositions.length !== 1) {
      throw new RangeError("The Argentine mobile prefix is ambiguous.");
    }
    const position = mobilePrefixPositions[0];
    digits = `${digits.slice(0, position)}${digits.slice(position + 2)}`;
  }
  if (!/^\d{10}$/.test(digits)) {
    throw new RangeError("phone must contain a valid ten-digit Argentine number.");
  }
  return `549${digits}`;
}
