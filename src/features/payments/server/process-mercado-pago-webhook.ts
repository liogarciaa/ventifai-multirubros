import "server-only";

import { createAdminClient } from "../../../lib/supabase/admin";
import {
  getMercadoPagoOrder,
  getMercadoPagoOrderPayment,
  getPaymentStatusFromOrder,
  getTenantAccessToken,
} from "./mercado-pago";

export async function processMercadoPagoWebhookEvent(eventKey: string) {
  const admin = createAdminClient();
  const { data: event, error: eventError } = await admin
    .from("mercado_pago_webhook_events")
    .select("*")
    .eq("event_key", eventKey)
    .maybeSingle();
  if (eventError) throw new Error(`No se pudo cargar el webhook: ${eventError.message}`);
  if (!event) throw new Error("No se encontró el webhook persistido.");
  if (event.status !== "pending") return;

  const { data: payment, error: paymentError } = await admin
    .from("payments")
    .select("tenant_id, appointment_id, external_reference, mp_order_id, amount, currency")
    .eq("provider", "mercado_pago")
    .eq("mp_order_id", event.mp_order_id)
    .maybeSingle();
  if (paymentError) {
    throw new Error(`No se pudo vincular el webhook con el pago: ${paymentError.message}`);
  }
  if (!payment || !payment.mp_order_id) {
    const { error: deferError } = await admin
      .from("mercado_pago_webhook_events")
      .update({
        attempts: event.attempts + 1,
        last_error: "La orden todavía no está vinculada a un pago local.",
      })
      .eq("event_key", eventKey)
      .eq("status", "pending");
    if (deferError) {
      throw new Error(`No se pudo reprogramar el webhook: ${deferError.message}`);
    }
    return;
  }

  const { accessToken, mpUserId } = await getTenantAccessToken(payment.tenant_id);
  const order = await getMercadoPagoOrder(accessToken, event.mp_order_id);
  if (
    order.id !== event.mp_order_id ||
    order.external_reference !== payment.external_reference ||
    order.external_reference !== payment.appointment_id
  ) {
    throw new Error("La orden consultada no coincide con la reserva local.");
  }
  if (mpUserId && String(order.user_id) !== mpUserId) {
    throw new Error("La orden pertenece a otra cuenta de Mercado Pago.");
  }
  if (
    Number(order.total_amount) !== Number(payment.amount) ||
    order.currency !== payment.currency
  ) {
    throw new Error("El monto o la moneda de la orden no coincide con el pago local.");
  }

  const status = getPaymentStatusFromOrder(order.status);
  const orderPayment = getMercadoPagoOrderPayment(order);
  if (
    status === "approved" &&
    orderPayment.paidAmount !== Number(payment.amount)
  ) {
    throw new Error("El total acreditado no coincide con el monto de la seña.");
  }

  const { data: appointmentConfirmed, error: updateError } = await admin.rpc(
    "apply_mercado_pago_order_update",
    {
      p_tenant_id: payment.tenant_id,
      p_appointment_id: payment.appointment_id,
      p_mp_order_id: event.mp_order_id,
      p_provider_payment_id: orderPayment.paymentId,
      p_payment_status: status,
      p_total_paid_amount: orderPayment.paidAmount,
      p_currency: orderPayment.currency,
    },
  );
  if (updateError) {
    throw new Error(`No se pudo aplicar el estado del pago: ${updateError.message}`);
  }

  const needsReview = status === "approved" && !appointmentConfirmed;
  const { error: finishError } = await admin
    .from("mercado_pago_webhook_events")
    .update({
      status: needsReview ? "needs_review" : "processed",
      attempts: event.attempts + 1,
      last_error: needsReview
        ? "Pago acreditado, pero el turno expiró o el horario ya no está disponible."
        : null,
      processed_at: new Date().toISOString(),
    })
    .eq("event_key", eventKey)
    .eq("status", "pending");
  if (finishError) {
    throw new Error(`No se pudo cerrar el procesamiento del webhook: ${finishError.message}`);
  }
}
