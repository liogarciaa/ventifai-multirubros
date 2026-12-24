"use server";

import { isSlotAvailable } from "../availability";
import { getProfessionalHoursForDate } from "../appointment-schedule";
import { validateBookingCreation } from "../booking-rules";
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
  if (creation.status !== "pendiente_pago") {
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
  return { id: data };
}
