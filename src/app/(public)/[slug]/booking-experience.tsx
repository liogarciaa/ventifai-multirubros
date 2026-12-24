"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { RUBROS } from "../../../config/rubros";
import { getProfessionalHoursForDate } from "../../../lib/appointment-schedule";
import { getAvailableSlots } from "../../../lib/availability";
import { calculateDepositAmount } from "../../../features/payments/schemas/deposit";
import { createPublicBooking } from "../../../lib/supabase/public-booking-actions";
import { createClient } from "../../../lib/supabase/client";
import type { Database } from "../../../lib/supabase/database.types";

type Tenant =
  Database["public"]["Functions"]["public_booking_tenants"]["Returns"][number];
type Service =
  Database["public"]["Functions"]["public_booking_services"]["Returns"][number];
type Professional =
  Database["public"]["Functions"]["public_booking_professionals"]["Returns"][number];
type ProfessionalHours =
  Database["public"]["Functions"]["public_booking_professional_hours"]["Returns"][number];
type BusyAppointment =
  Database["public"]["Functions"]["public_booking_appointments"]["Returns"][number];
type BlockedTime =
  Database["public"]["Functions"]["public_booking_blocked_times"]["Returns"][number];

function getDateChoices(timeZone: string) {
  const todayParts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(new Date());
  const year = Number(todayParts.find((part) => part.type === "year")?.value);
  const month = Number(todayParts.find((part) => part.type === "month")?.value);
  const day = Number(todayParts.find((part) => part.type === "day")?.value);

  return Array.from({ length: 5 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1, day + index, 12));
    return {
      key: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`,
      weekday: new Intl.DateTimeFormat("es-AR", { weekday: "short", timeZone: "UTC" }).format(date).replace(".", ""),
      day: date.getUTCDate(),
      label: index === 0 ? "Hoy" : index === 1 ? "Mañana" : new Intl.DateTimeFormat("es-AR", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(date),
    };
  });
}

function makeQueryRange(date: string) {
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - 1);
  const end = new Date(`${date}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  return { start: start.toISOString(), end: end.toISOString() };
}

function formatTime(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

function formatPrice(price: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(price);
}

export default function BookingExperience({
  tenant,
  services,
  professionals,
  professionalHours: initialProfessionalHours,
  galleryUrls,
}: {
  tenant: Tenant;
  services: Service[];
  professionals: Professional[];
  professionalHours: ProfessionalHours[];
  galleryUrls: string[];
}) {
  const params = useParams<{ slug: string }>();
  const supabase = useMemo(() => createClient(), []);
  const theme = tenant.rubro === "barberia" ? "barberia" : "manicuria";
  const category = RUBROS[tenant.rubro as keyof typeof RUBROS]?.label ?? tenant.rubro;
  const dates = useMemo(() => getDateChoices(tenant.timezone), [tenant.timezone]);
  const [serviceId, setServiceId] = useState(services[0]?.service_id ?? "");
  const [professionalId, setProfessionalId] = useState(professionals[0]?.professional_id ?? "");
  const [professionalHours, setProfessionalHours] = useState(initialProfessionalHours);
  const [selectedDate, setSelectedDate] = useState(dates[0].key);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [appointments, setAppointments] = useState<BusyAppointment[]>([]);
  const [blockedTimes, setBlockedTimes] = useState<BlockedTime[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [loadingError, setLoadingError] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [bookingError, setBookingError] = useState("");
  const [bookingId, setBookingId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const service = services.find((item) => item.service_id === serviceId);
  const selectedProfessional = professionals.find(
    (item) => item.professional_id === professionalId,
  );
  const depositAmount = service
    ? calculateDepositAmount(
        service.price,
        service.deposit_type,
        service.deposit_value,
      )
    : 0;
  const [paymentNotice, setPaymentNotice] = useState("");

  useEffect(() => {
    const paymentResult = new URLSearchParams(window.location.search).get("payment");
    if (paymentResult === "success") {
      setPaymentNotice(
        "Estamos verificando el pago. El turno se confirma cuando Mercado Pago acredite la seña.",
      );
    } else if (paymentResult === "pending") {
      setPaymentNotice(
        "El pago está pendiente. El turno se confirma cuando Mercado Pago acredite la seña.",
      );
    } else if (paymentResult === "failure") {
      setPaymentNotice("El pago no se completó. Si necesitás ayuda, contactá con el negocio.");
    }
  }, []);

  const loadAvailability = useCallback(async (date: string) => {
    const range = makeQueryRange(date);
    const [appointmentsResult, blocksResult, hoursResult] = await Promise.all([
      supabase.rpc("public_booking_appointments", {
        p_tenant_slug: params.slug,
        p_range_start: range.start,
        p_range_end: range.end,
      }),
      supabase.rpc("public_booking_blocked_times", {
        p_tenant_slug: params.slug,
        p_range_start: range.start,
        p_range_end: range.end,
      }),
      supabase.rpc("public_booking_professional_hours", {
        p_tenant_slug: params.slug,
      }),
    ]);

    if (appointmentsResult.error) throw new Error(appointmentsResult.error.message);
    if (blocksResult.error) throw new Error(blocksResult.error.message);
    if (hoursResult.error) throw new Error(hoursResult.error.message);
    return {
      appointments: appointmentsResult.data,
      blockedTimes: blocksResult.data,
      professionalHours: hoursResult.data,
    };
  }, [params.slug, supabase]);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    let refreshAgain = false;
    let initialLoad = true;
    const refreshAvailability = async () => {
      if (!active) return;
      if (refreshing) {
        refreshAgain = true;
        return;
      }

      refreshing = true;
      try {
        do {
          refreshAgain = false;
          const availability = await loadAvailability(selectedDate);
          if (!active) return;

          setAppointments(availability.appointments);
          setBlockedTimes(availability.blockedTimes);
          setProfessionalHours(availability.professionalHours);
          setLoadingError("");
        } while (active && refreshAgain);
      } catch (error) {
        if (active) {
          setLoadingError(
            error instanceof Error ? error.message : "No se pudo actualizar la disponibilidad.",
          );
        }
      } finally {
        refreshing = false;
        if (active && initialLoad) {
          initialLoad = false;
          setLoadingSlots(false);
        }
      }
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refreshAvailability();
    };
    const refreshOnFocus = () => void refreshAvailability();
    const channel = supabase
      .channel(`booking-availability:${params.slug}`, {
        config: { private: false },
      })
      .on("broadcast", { event: "availability_changed" }, () => {
        void refreshAvailability();
      })
      .subscribe((status) => {
        console.log("[Realtime /booking]", status);
      });

    setLoadingSlots(true);
    setLoadingError("");
    void refreshAvailability();
    const intervalId = window.setInterval(refreshWhenVisible, 15_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshOnFocus);
    window.addEventListener("pageshow", refreshOnFocus);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshOnFocus);
      window.removeEventListener("pageshow", refreshOnFocus);
      void supabase.removeChannel(channel);
    };
  }, [loadAvailability, params.slug, selectedDate, supabase]);

  const availableTimes = useMemo(() => {
    if (!service || !selectedProfessional) return [];
    const ranges = getProfessionalHoursForDate(
      professionalHours,
      selectedProfessional.professional_id,
      selectedDate,
    );
    const slots = getAvailableSlots({
      date: selectedDate,
      ranges,
      durationMinutes: service.duration_minutes,
      slotIntervalMinutes: selectedProfessional.slot_duration_minutes,
      appointments: appointments
        .filter((appointment) => appointment.professional_id === professionalId)
        .map((appointment) => ({
          starts_at: appointment.starts_at,
          ends_at: appointment.ends_at,
          status: appointment.status,
          expires_at: appointment.expires_at,
        })),
      blockedTimes: blockedTimes.map((block) => ({
        starts_at: block.starts_at,
        ends_at: block.ends_at,
        professional_id: block.professional_id,
      })),
      now: new Date(),
      minimumAdvanceMinutes: 30,
      timeZone: tenant.timezone,
      professionalId,
    });
    return slots.map((slot) => formatTime(slot, tenant.timezone));
  }, [
    appointments,
    blockedTimes,
    professionalHours,
    selectedDate,
    selectedProfessional,
    service,
    tenant.timezone,
  ]);

  useEffect(() => {
    if (
      selectedTime &&
      !loadingSlots &&
      !loadingError &&
      !availableTimes.some((time) => time === selectedTime)
    ) {
      setSelectedTime(null);
      setBookingError("Ese horario ya fue reservado. Elegí otro.");
    }
  }, [availableTimes, loadingError, loadingSlots, selectedTime]);

  function resetSelection() {
    setSelectedTime(null);
    setBookingError("");
    setBookingId("");
  }

  async function submitBooking() {
    if (!service || !selectedProfessional || !selectedTime) return;
    setSubmitting(true);
    setBookingError("");
    try {
      const matchingSlot = getAvailableSlots({
        date: selectedDate,
        ranges: getProfessionalHoursForDate(
          professionalHours,
          selectedProfessional.professional_id,
          selectedDate,
        ),
        durationMinutes: service.duration_minutes,
        slotIntervalMinutes: selectedProfessional.slot_duration_minutes,
        appointments: appointments
          .filter((appointment) => appointment.professional_id === professionalId)
          .map((appointment) => ({
            starts_at: appointment.starts_at,
            ends_at: appointment.ends_at,
            status: appointment.status,
            expires_at: appointment.expires_at,
          })),
        blockedTimes: blockedTimes.map((block) => ({
          starts_at: block.starts_at,
          ends_at: block.ends_at,
          professional_id: block.professional_id,
        })),
        now: new Date(),
        minimumAdvanceMinutes: 30,
        timeZone: tenant.timezone,
        professionalId,
      }).find((slot) => formatTime(slot, tenant.timezone) === selectedTime);
      if (!matchingSlot) {
        throw new Error("Ese horario ya no está disponible. Elegí otro.");
      }
      const result = await createPublicBooking({
        tenantSlug: tenant.slug,
        serviceId,
        professionalId,
        customerName,
        customerEmail,
        whatsapp,
        startsAt: matchingSlot.toISOString(),
      });
      if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      setBookingId(result.id);
      setSelectedTime(null);
      setCustomerName("");
      setCustomerEmail("");
      setWhatsapp("");
      try {
        const availability = await loadAvailability(selectedDate);
        setAppointments(availability.appointments);
        setBlockedTimes(availability.blockedTimes);
        setLoadingError("");
      } catch (refreshError) {
        setLoadingError(
          refreshError instanceof Error
            ? refreshError.message
            : "No se pudo actualizar la disponibilidad.",
        );
      }
    } catch (error) {
      const errorText = error instanceof Error ? error.message : "No se pudo crear la reserva.";
      const slotWasTaken = errorText.startsWith("Ese horario");
      if (slotWasTaken) setSelectedTime(null);
      setBookingError(
        slotWasTaken
          ? "Ese horario acaba de ser reservado por otra persona. Ya actualizamos la disponibilidad; elegí otro."
          : errorText,
      );
      try {
        const availability = await loadAvailability(selectedDate);
        setAppointments(availability.appointments);
        setBlockedTimes(availability.blockedTimes);
        setLoadingError("");
      } catch (refreshError) {
        setLoadingError(
          refreshError instanceof Error
            ? refreshError.message
            : "No se pudo actualizar la disponibilidad.",
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  const businessInitial = tenant.name.trim().charAt(0).toUpperCase();

  return (
    <main className="booking-page" data-theme={theme}>
      <header className="booking-topbar">
        <a className="booking-brand" href={`/${params.slug}`} aria-label={`${tenant.name}, inicio`}>
          <span className="booking-brand-mark">{businessInitial}</span>
          <span>{tenant.name}</span>
        </a>
        <span className="booking-secure"><span aria-hidden="true">✦</span> Reserva segura</span>
      </header>

      <section className="booking-hero">
        <div className="booking-hero-art" aria-hidden="true">
          <span className="hero-art-line hero-art-line-one" />
          <span className="hero-art-line hero-art-line-two" />
          <span className="hero-art-stamp">{theme === "barberia" ? "✳" : "✿"}</span>
          <span className="hero-art-label">{tenant.name.toLocaleUpperCase("es-AR")}</span>
        </div>
        <div className="booking-profile">
          <div className="booking-avatar">{businessInitial}</div>
          <div className="booking-profile-copy">
            <div className="booking-rating"><span aria-label="Reserva online">★★★★★</span> Reserva online</div>
            <h1>{tenant.name}</h1>
            <p>{category}</p>
          </div>
          <span className="booking-open"><i /> Reservas abiertas</span>
        </div>
        <p className="booking-intro">Elegí tu servicio, quién te atiende y un horario disponible.</p>
      </section>

      {galleryUrls.length > 0 && (
        <section className="booking-gallery" aria-label={`Galería de fotos de ${tenant.name}`}>
          <h2>Conocé el espacio</h2>
          <div className="booking-gallery-grid">
            {galleryUrls.map((url, index) => (
              <a href={url} target="_blank" rel="noreferrer" key={url}>
                <img src={url} alt={`Foto ${index + 1} de ${tenant.name}`} loading="lazy" />
              </a>
            ))}
          </div>
        </section>
      )}

      {paymentNotice && (
        <p className="booking-payment-return" role="status">
          {paymentNotice}
        </p>
      )}

      {services.length === 0 || professionals.length === 0 ? (
        <p className="booking-storage-error" role="alert">Este negocio todavía no publicó servicios y profesionales disponibles.</p>
      ) : (
        <div className="booking-content">
          <section className="booking-flow" aria-label="Reservar un turno">
            <section className="booking-step">
              <div className="booking-step-heading"><span className="booking-step-number">01</span><div><h2>Elegí tu servicio</h2><p>¿Qué te gustaría hacerte?</p></div></div>
              <div className="booking-service-list">
                {services.map((item) => (
                  <button
                    className={`booking-service${serviceId === item.service_id ? " selected" : ""}`}
                    key={item.service_id}
                    type="button"
                    onClick={() => { setServiceId(item.service_id); resetSelection(); }}
                    aria-pressed={serviceId === item.service_id}
                  >
                    <span className="booking-radio" aria-hidden="true">{serviceId === item.service_id && <i />}</span>
                    <span className="booking-service-copy"><strong>{item.name}</strong><small>{item.duration_minutes} min</small></span>
                    <span className="booking-price">{formatPrice(item.price, item.currency)}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="booking-step">
              <div className="booking-step-heading"><span className="booking-step-number">02</span><div><h2>Elegí quién te atiende</h2><p>Todo nuestro equipo está para vos.</p></div></div>
              <div className="booking-professionals">
                {professionals.map((person, index) => (
                  <button
                    className={`booking-professional${professionalId === person.professional_id ? " selected" : ""}`}
                    key={person.professional_id}
                    type="button"
                    onClick={() => { setProfessionalId(person.professional_id); resetSelection(); }}
                    aria-pressed={professionalId === person.professional_id}
                  >
                    <span className={`professional-avatar professional-avatar-${index % 2}`}>{person.display_name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase()}</span>
                    <span><strong>{person.display_name}</strong><small>{person.public_bio || "Profesional"}</small></span>
                    <span className="booking-radio" aria-hidden="true">{professionalId === person.professional_id && <i />}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="booking-step">
              <div className="booking-step-heading"><span className="booking-step-number">03</span><div><h2>Elegí día y horario</h2><p>Próximos días disponibles</p></div></div>
              <div className="booking-date-list" aria-label="Días disponibles">
                {dates.map((date) => (
                  <button className={`booking-date${selectedDate === date.key ? " selected" : ""}`} key={date.key} type="button" onClick={() => { setSelectedDate(date.key); resetSelection(); }} aria-pressed={selectedDate === date.key}>
                    <span>{date.weekday}</span><strong>{date.day}</strong><small>{date.label === "Hoy" || date.label === "Mañana" ? date.label : new Intl.DateTimeFormat("es-AR", { month: "short", timeZone: "UTC" }).format(new Date(`${date.key}T12:00:00Z`)).replace(".", "")}</small>
                  </button>
                ))}
              </div>
              <div className="booking-time-heading"><span>HORARIOS DISPONIBLES</span><span><i /> {tenant.timezone}</span></div>
              <div className="booking-time-list">
                {availableTimes.map((time) => {
                  const unavailable = loadingSlots || Boolean(loadingError);
                  return (
                    <button className={`booking-time${selectedTime === time ? " selected" : ""}`} key={time} type="button" disabled={unavailable} onClick={() => { setSelectedTime(time); setBookingError(""); }} aria-pressed={selectedTime === time}>
                      {time}{unavailable && <span className="sr-only"> no disponible</span>}
                    </button>
                  );
                })}
              </div>
              {!loadingSlots && !loadingError && availableTimes.length === 0 && <p className="booking-storage-error" role="status">No hay horarios disponibles para este día.</p>}
              {loadingError && <p className="booking-storage-error" role="alert">{loadingError}</p>}
              {selectedTime &&               <div className="booking-lock-notice" role="status"><span className="booking-lock-icon" aria-hidden="true">◷</span><span><strong>Horario seleccionado</strong><small>El horario queda reservado provisoriamente al completar tus datos.</small></span></div>}
            </section>
          </section>

          <aside className="booking-summary">
            <div className="booking-summary-title"><span>✦</span><h2>Tu reserva</h2></div>
            <div className="booking-summary-service"><span className="summary-service-icon">{theme === "barberia" ? "✂" : "✿"}</span><span><strong>{service?.name}</strong><small>{service?.duration_minutes} min · {selectedProfessional?.display_name}</small></span></div>
            <div className="booking-summary-row"><span>Día y hora</span><strong>{selectedTime ? `${dates.find((date) => date.key === selectedDate)?.label}, ${selectedTime}` : "Elegí un horario"}</strong></div>
            <div className="booking-summary-row"><span>Precio del servicio</span><strong>{service ? formatPrice(service.price, service.currency) : "—"}</strong></div>
            <div className="booking-deposit-row">
              <span>
                {depositAmount > 0 ? "Seña a pagar" : "Seña a coordinar"}
                <small>
                 {depositAmount > 0
                   ? "Se confirma al acreditarse el pago"
                   : "Confirmación provisoria por 15 minutos"}
                </small>
              </span>
              <strong>
                {depositAmount > 0 && service
                 ? formatPrice(depositAmount, service.currency)
                 : "—"}
              </strong>
            </div>
            {bookingId ? (
              <div className="booking-payment-success" role="status"><span>✓</span><div><strong>¡Horario reservado provisoriamente!</strong><small>Reserva {bookingId.slice(0, 8)} · {depositAmount > 0 ? "pendiente de pago." : "seña a coordinar con el negocio."}</small></div></div>
            ) : (
              <form className="booking-customer-form" onSubmit={(event) => { event.preventDefault(); void submitBooking(); }}>
                <label>Nombre<input required maxLength={120} value={customerName} onChange={(event) => setCustomerName(event.target.value)} autoComplete="name" /></label>
                <label>Email {depositAmount > 0 ? "(obligatorio para el pago)" : "(opcional)"}<input required={depositAmount > 0} type="email" value={customerEmail} onChange={(event) => setCustomerEmail(event.target.value)} autoComplete="email" /></label>
                <label>WhatsApp<input required type="tel" value={whatsapp} onChange={(event) => setWhatsapp(event.target.value)} autoComplete="tel" /></label>
                {bookingError && <p className="booking-storage-error" role="alert">{bookingError}</p>}
                <button className="booking-pay-button" type="submit" disabled={!selectedTime || submitting}>
                  {submitting ? "Reservando…" : depositAmount > 0 ? "Reservar y pagar seña" : "Reservar turno"} <span aria-hidden="true">→</span>
                </button>
              </form>
            )}
            <p className="booking-payment-caption">La reserva queda pendiente de pago por 15 minutos.</p>
            <div className="booking-cancel-policy"><span aria-hidden="true">ⓘ</span> Si otro cliente reserva antes, te avisaremos para elegir otro horario.</div>
          </aside>
        </div>
      )}
      <footer className="booking-footer">Sistema de turnos por <strong>Ventifai</strong></footer>
    </main>
  );
}
