"use server";

import { randomUUID } from "node:crypto";
import { isSlotAvailable } from "../availability";
import { getProfessionalHoursForDate } from "../appointment-schedule";
import { validateBookingCreation } from "../booking-rules";
import { calculateDepositAmount } from "../../features/payments/schemas/deposit";
import {
  createCheckoutOrder,
  getAppUrl,
  getPaymentStatusFromOrder,
  getTenantAccessToken,
} from "../../features/payments/server/mercado-pago";
import { processMercadoPagoWebhookEvent } from "../../features/payments/server/process-mercado-pago-webhook";
import { createAdminClient } from "./admin";
import { createClient } from "./server";

export type PublicBookingInput = {
  tenantSlug: string;
  serviceId: string;
  professionalId: string;
  customerName: string;
  customerEmail: string;
  whatsapp: string;
  startsAt: string;
};

function queryRange(date: string) {
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 1);
  const end = new Date(`${date}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  return { start: start.toISOString(), end: end.toISOString() };
}

export async function createPublicBooking(input: PublicBookingInput) {
  const customerName = input.customerName.trim();
  const whatsapp = input.whatsapp.trim();
  const customerEmail = input.customerEmail.trim() || null;
  const startsAt = new Date(input.startsAt);
  if (
    !input.tenantSlug ||
    !input.serviceId ||
    !input.professionalId ||
    customerName.length === 0 ||
    customerName.length > 120 ||
    whatsapp.length === 0 ||
    !Number.isFinite(startsAt.getTime()) ||
    (customerEmail !== null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))
  ) {
    throw new Error("Completá los datos de la reserva correctamente.");
  }

  const supabase = await createClient();
  const range = queryRange(startsAt.toISOString().slice(0, 10));
  const [
    tenantResult,
    serviceResult,
    professionalsResult,
    professionalHoursResult,
    appointmentsResult,
    blocksResult,
  ] =
    await Promise.all([
      supabase.rpc("public_booking_tenants", {
        p_tenant_slug: input.tenantSlug,
      }),
      supabase.rpc("public_booking_services", {
        p_tenant_slug: input.tenantSlug,
      }),
      supabase.rpc("public_booking_professionals", {
        p_tenant_slug: input.tenantSlug,
      }),
      supabase.rpc("public_booking_professional_hours", {
        p_tenant_slug: input.tenantSlug,
      }),
      supabase.rpc("public_booking_appointments", {
        p_tenant_slug: input.tenantSlug,
        p_range_start: range.start,
        p_range_end: range.end,
      }),
      supabase.rpc("public_booking_blocked_times", {
        p_tenant_slug: input.tenantSlug,
        p_range_start: range.start,
        p_range_end: range.end,
      }),
    ]);

  if (tenantResult.error) throw new Error(tenantResult.error.message);
  if (serviceResult.error) throw new Error(serviceResult.error.message);
  if (professionalsResult.error) throw new Error(professionalsResult.error.message);
  if (professionalHoursResult.error) throw new Error(professionalHoursResult.error.message);
  if (appointmentsResult.error) throw new Error(appointmentsResult.error.message);
  if (blocksResult.error) throw new Error(blocksResult.error.message);
  const tenant = tenantResult.data[0];
  const service = serviceResult.data.find(
    (candidate) => candidate.service_id === input.serviceId,
  );
  const professional = professionalsResult.data.find(
    (candidate) => candidate.professional_id === input.professionalId,
  );
  if (tenant && !tenant.activo) {
    throw new Error("La agenda está temporalmente pausada. Contactá directamente con el local.");
  }
  if (!tenant || !service || !professional) {
    throw new Error("El negocio, servicio o profesional ya no están disponibles.");
  }
  const depositAmount = calculateDepositAmount(
    service.price,
    service.deposit_type,
    service.deposit_value,
  );
  if (depositAmount > 0 && !customerEmail) {
    throw new Error("Ingresá tu email para continuar con el pago de la seña.");
  }

  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: tenant.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(startsAt);
  const creation = validateBookingCreation(
    { origen: "web", requiere_senia: true, cliente_whatsapp: whatsapp },
    new Date(),
  );
  if (creation.status !== "pending") {
    throw new Error("No se pudo validar el estado inicial de la reserva.");
  }
  const available = isSlotAvailable(startsAt, {
    date,
    ranges: getProfessionalHoursForDate(
      professionalHoursResult.data,
      professional.professional_id,
      date,
    ),
    durationMinutes: service.duration_minutes,
    slotIntervalMinutes: professional.slot_duration_minutes,
    appointments: appointmentsResult.data
      .filter((appointment) => appointment.professional_id === input.professionalId)
      .map((appointment) => ({
        ...appointment,
        expires_at: appointment.expires_at,
      })),
    blockedTimes: blocksResult.data.map((block) => ({
      ...block,
      tenant_id: input.tenantSlug,
    })),
    now: new Date(),
    minimumAdvanceMinutes: 30,
    timeZone: tenant.timezone,
    tenantId: input.tenantSlug,
    professionalId: input.professionalId,
  });
  if (!available) {
    throw new Error("Ese horario ya no está disponible. Elegí otro.");
  }

  let admin: ReturnType<typeof createAdminClient> | null = null;
  let tenantId: string | null = null;
  let paymentAccess: Awaited<ReturnType<typeof getTenantAccessToken>> | null = null;
  let notificationUrl: string | null = null;
  if (depositAmount > 0) {
    admin = createAdminClient();
    const { data: tenantRecord, error: tenantError } = await admin
      .from("tenants")
      .select("id")
      .eq("slug", input.tenantSlug)
      .eq("status", "active")
      .eq("activo", true)
      .maybeSingle();
    if (tenantError) {
      throw new Error(`No se pudo validar el negocio para cobrar: ${tenantError.message}`);
    }
    if (!tenantRecord) {
      throw new Error("El negocio ya no está disponible para recibir reservas.");
    }
    tenantId = tenantRecord.id;
    paymentAccess = await getTenantAccessToken(tenantId);
    notificationUrl = new URL(
      "/api/webhooks/mercadopago",
      getAppUrl(),
    ).toString();
  }

  const { data, error } = await supabase.rpc("create_public_booking", {
    p_tenant_slug: input.tenantSlug,
    p_service_id: input.serviceId,
    p_professional_id: input.professionalId,
    p_customer_name: customerName,
    p_customer_email: customerEmail,
    p_cliente_whatsapp: whatsapp,
    p_starts_at: startsAt.toISOString(),
  });
  if (error) {
    if (error.code === "23P01") {
      throw new Error("Ese horario acaba de ser reservado por otra persona. Elegí otro.");
    }
    if (error.code === "P0002") {
      throw new Error("La agenda está temporalmente pausada. Contactá directamente con el local.");
    }
    throw new Error(error.message);
  }

  if (depositAmount === 0) return { id: data, checkoutUrl: null };
  if (!admin || !tenantId || !paymentAccess || !customerEmail || !notificationUrl) {
    throw new Error("No se pudo preparar el pago de la seña.");
  }

  const idempotencyKey = randomUUID();
  const { data: payment, error: paymentInsertError } = await admin
    .from("payments")
    .insert({
      tenant_id: tenantId,
      appointment_id: data,
      provider: "mercado_pago",
      external_reference: data,
      status: "created",
      amount: depositAmount,
      currency: service.currency,
      idempotency_key: idempotencyKey,
    })
    .select("id")
    .single();
  if (paymentInsertError) {
    const { error: cancelError } = await admin
      .from("appointments")
      .update({ status: "cancelled" })
      .eq("tenant_id", tenantId)
      .eq("id", data)
      .eq("status", "pending");
    if (cancelError) {
      console.error("[Reserva] No se pudo liberar una reserva sin pago:", cancelError.message);
    }
    throw new Error(`No se pudo registrar el pago de la seña: ${paymentInsertError.message}`);
  }

  let order: Awaited<ReturnType<typeof createCheckoutOrder>>;
  try {
    order = await createCheckoutOrder({
      accessToken: paymentAccess.accessToken,
      amount: depositAmount,
      appointmentId: data,
      customerEmail,
      expectedMpUserId: paymentAccess.mpUserId,
      idempotencyKey,
      notificationUrl,
      serviceName: service.name,
      tenantSlug: input.tenantSlug,
    });
  } catch (orderError) {
    const { error: paymentCancelError } = await admin
      .from("payments")
      .update({ status: "cancelled" })
      .eq("id", payment.id);
    const { error: appointmentCancelError } = await admin
      .from("appointments")
      .update({ status: "cancelled" })
      .eq("tenant_id", tenantId)
      .eq("id", data)
      .eq("status", "pending");
    if (paymentCancelError || appointmentCancelError) {
      console.error("[Reserva] Falló la limpieza del intento de pago:", {
        payment: paymentCancelError?.message,
        appointment: appointmentCancelError?.message,
      });
      throw new Error(
        "No se pudo crear el link de pago ni liberar correctamente el horario. Contactá al negocio.",
      );
    }
    throw new Error(
      orderError instanceof Error
        ? orderError.message
        : "No se pudo crear el link de pago.",
    );
  }

  const { error: orderUpdateError } = await admin
    .from("payments")
    .update({
      mp_order_id: order.id,
      status: getPaymentStatusFromOrder(order.status),
    })
    .eq("id", payment.id);
  if (orderUpdateError) {
    const { error: paymentCancelError } = await admin
      .from("payments")
      .update({ status: "cancelled" })
      .eq("id", payment.id);
    const { error: appointmentCancelError } = await admin
      .from("appointments")
      .update({ status: "cancelled" })
      .eq("tenant_id", tenantId)
      .eq("id", data)
      .eq("status", "pending");
    console.error("[Reserva] No se pudo guardar la orden de Mercado Pago:", {
      order: orderUpdateError.message,
      payment: paymentCancelError?.message,
      appointment: appointmentCancelError?.message,
    });
    throw new Error("No se pudo guardar el link de pago. Volvé a intentar la reserva.");
  }

  const { data: earlyEvents, error: earlyEventsError } = await admin
    .from("mercado_pago_webhook_events")
    .select("event_key")
    .eq("mp_order_id", order.id)
    .eq("status", "pending");
  if (earlyEventsError) {
    console.error(
      "[Reserva] No se pudieron reintentar notificaciones tempranas:",
      earlyEventsError.message,
    );
  } else {
    for (const event of earlyEvents) {
      try {
        await processMercadoPagoWebhookEvent(event.event_key);
      } catch (eventError) {
        console.error(
          "[Reserva] No se pudo procesar una notificación temprana:",
          eventError,
        );
      }
    }
  }

  return { id: data, checkoutUrl: order.checkoutUrl };
}
