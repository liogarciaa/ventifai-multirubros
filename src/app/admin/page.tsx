"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { getAvailableSlots } from "../../lib/availability";
import { validateBookingCreation } from "../../lib/booking-rules";
import { APPOINTMENT_SLOT_TIMES } from "../../lib/appointment-schedule";
import { createClient } from "../../lib/supabase/client";
import type { Database } from "../../lib/supabase/database.types";
import TenantGalleryManager from "./tenant-gallery-manager";
import "./admin.css";

type Tenant = Database["public"]["Tables"]["tenants"]["Row"];
type Service = Database["public"]["Tables"]["services"]["Row"];
type Professional = Database["public"]["Tables"]["professionals"]["Row"];
type Appointment = Database["public"]["Tables"]["appointments"]["Row"];
type Payment = Database["public"]["Tables"]["payments"]["Row"];
type BlockedTime = Database["public"]["Tables"]["blocked_times"]["Row"];
type AgendaStatus = "confirmed" | "pending" | "cancelled" | "conflict";
type BalancePeriod = "today" | "week" | "month";
type BalanceBreakdownItem = {
  id: string;
  label: string;
  count: number;
  amounts: Record<string, number>;
};

const STATUS_LABELS: Record<AgendaStatus, string> = {
  confirmed: "Confirmado",
  pending: "Pendiente de pago",
  cancelled: "Cancelado",
  conflict: "Requiere revisión",
};

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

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
      day: date.getUTCDate(),
      weekday: new Intl.DateTimeFormat("es-AR", { weekday: "short", timeZone: "UTC" }).format(date).replace(".", ""),
      label: index === 0 ? "Hoy" : index === 1 ? "Mañana" : new Intl.DateTimeFormat("es-AR", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" }).format(date),
    };
  });
}

function dateKey(value: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function timeLabel(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function localInstant(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let timestamp = target;
  for (let index = 0; index < 4; index += 1) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(timestamp));
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value);
    const represented = Date.UTC(
      value("year"),
      value("month") - 1,
      value("day"),
      value("hour"),
      value("minute"),
    );
    const difference = target - represented;
    if (difference === 0) break;
    timestamp += difference;
  }
  const result = new Date(timestamp);
  if (timeLabel(result.toISOString(), timeZone) !== time) {
    throw new Error("La hora local seleccionada no existe por un cambio horario.");
  }
  return result;
}

function shiftDateKey(date: string, days: number) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days, 12)).toISOString().slice(0, 10);
}

function getBalanceRange(period: BalancePeriod, timeZone: string) {
  const today = dateKey(new Date().toISOString(), timeZone);
  let startDate = today;
  let endDate = shiftDateKey(today, 1);

  if (period === "week") {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    startDate = shiftDateKey(today, -((weekday + 6) % 7));
    endDate = shiftDateKey(startDate, 7);
  } else if (period === "month") {
    const [year, month] = today.split("-").map(Number);
    startDate = `${today.slice(0, 7)}-01`;
    endDate = new Date(Date.UTC(year, month, 1, 12)).toISOString().slice(0, 10);
  }

  return {
    start: localInstant(startDate, "00:00", timeZone).toISOString(),
    end: localInstant(endDate, "00:00", timeZone).toISOString(),
  };
}

function addCurrencyAmount(amounts: Record<string, number>, currency: string, amount: number) {
  amounts[currency] = (amounts[currency] ?? 0) + amount;
}

function formatCurrency(amount: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatCurrencyTotals(amounts: Record<string, number>) {
  const entries = Object.entries(amounts);
  if (entries.length === 0) return formatCurrency(0, "ARS");
  return entries.map(([currency, amount]) => formatCurrency(amount, currency)).join(" · ");
}

function appointmentStatus(status: string): AgendaStatus {
  if (status === "confirmado" || status === "confirmada") return "confirmed";
  if (status === "pendiente_pago") return "pending";
  if (status === "conflicto_revision") return "conflict";
  return "cancelled";
}

function isActive(status: string) {
  return status === "confirmado" || status === "confirmada" || status === "pendiente_pago";
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export default function AdminAgendaPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [workspaceLoading, setWorkspaceLoading] = useState(false);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [blockedTimes, setBlockedTimes] = useState<BlockedTime[]>([]);
  const [activeTab, setActiveTab] = useState<"agenda" | "balance">("agenda");
  const [balancePeriod, setBalancePeriod] = useState<BalancePeriod>("today");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [selectedDate, setSelectedDate] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualName, setManualName] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [manualServiceId, setManualServiceId] = useState("");
  const [manualProfessionalId, setManualProfessionalId] = useState("");
  const [manualDate, setManualDate] = useState("");
  const [manualTime, setManualTime] = useState("");
  const [serviceName, setServiceName] = useState("");
  const [serviceDuration, setServiceDuration] = useState("30");
  const [servicePrice, setServicePrice] = useState("");
  const [newProfessionalName, setNewProfessionalName] = useState("");
  const [newProfessionalSlotDuration, setNewProfessionalSlotDuration] = useState("30");
  const [blockProfessionalId, setBlockProfessionalId] = useState("");
  const [blockDate, setBlockDate] = useState("");
  const [blockStart, setBlockStart] = useState("09:00");
  const [blockEnd, setBlockEnd] = useState("10:00");
  const [blockDescription, setBlockDescription] = useState("");

  const loadWorkspace = useCallback(async (userId: string) => {
    setWorkspaceLoading(true);
    setError("");
    const memberships = await supabase
      .from("tenant_memberships")
      .select("tenant_id, role")
      .eq("user_id", userId)
      .order("created_at")
      .limit(1);
    if (memberships.error) {
      setError(memberships.error.message);
      setWorkspaceLoading(false);
      return;
    }
    const membership = memberships.data[0];
    if (!membership) {
      setTenant(null);
      setServices([]);
      setProfessionals([]);
      setAppointments([]);
      setPayments([]);
      setBlockedTimes([]);
      setWorkspaceLoading(false);
      router.replace("/admin/onboarding");
      return;
    }
    const [tenantResult, servicesResult, professionalsResult, appointmentsResult, paymentsResult, blocksResult] =
      await Promise.all([
        supabase.from("tenants").select("*").eq("id", membership.tenant_id).maybeSingle(),
        supabase.from("services").select("*").eq("tenant_id", membership.tenant_id).order("sort_order"),
        supabase.from("professionals").select("*").eq("tenant_id", membership.tenant_id).order("sort_order"),
        supabase.from("appointments").select("*").eq("tenant_id", membership.tenant_id).order("starts_at"),
        supabase.from("payments").select("*").eq("tenant_id", membership.tenant_id),
        supabase.from("blocked_times").select("*").eq("tenant_id", membership.tenant_id).order("starts_at"),
      ]);
    if (tenantResult.error) {
      setError(tenantResult.error.message);
      setWorkspaceLoading(false);
      return;
    }
    if (!tenantResult.data) {
      setTenant(null);
      setServices([]);
      setProfessionals([]);
      setAppointments([]);
      setPayments([]);
      setBlockedTimes([]);
      setWorkspaceLoading(false);
      router.replace("/admin/onboarding");
      return;
    }
    const failed = [servicesResult, professionalsResult, appointmentsResult, paymentsResult, blocksResult]
      .find((result) => result.error);
    if (failed?.error) {
      setError(failed.error.message);
    } else {
      setTenant(tenantResult.data);
      const loadedServices = servicesResult.data ?? [];
      const loadedProfessionals = professionalsResult.data ?? [];
      setServices(loadedServices);
      setProfessionals(loadedProfessionals);
      setAppointments(appointmentsResult.data ?? []);
      setPayments(paymentsResult.data ?? []);
      setBlockedTimes(blocksResult.data ?? []);
      const dates = getDateChoices(tenantResult.data.timezone);
      setSelectedDate((current) => current || dates[0].key);
      setManualDate((current) => current || dates[0].key);
      setBlockDate((current) => current || dates[0].key);
      setManualServiceId((current) => current || loadedServices[0]?.id || "");
      setManualProfessionalId((current) => current || loadedProfessionals[0]?.id || "");
    }
    setWorkspaceLoading(false);
  }, [router, supabase]);

  const refreshWorkspaceData = useCallback(async (tenantId: string) => {
    const [appointmentsResult, paymentsResult, blocksResult] = await Promise.all([
      supabase.from("appointments").select("*").eq("tenant_id", tenantId).order("starts_at"),
      supabase.from("payments").select("*").eq("tenant_id", tenantId),
      supabase.from("blocked_times").select("*").eq("tenant_id", tenantId).order("starts_at"),
    ]);
    const errors: string[] = [];
    if (appointmentsResult.error) errors.push(appointmentsResult.error.message);
    else setAppointments(appointmentsResult.data ?? []);
    if (paymentsResult.error) errors.push(paymentsResult.error.message);
    else setPayments(paymentsResult.data ?? []);
    if (blocksResult.error) errors.push(blocksResult.error.message);
    else setBlockedTimes(blocksResult.data ?? []);
    if (errors.length > 0) setError(errors.join(" · "));
  }, [supabase]);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) setError(sessionError.message);
      setSession(data.session);
      if (data.session) void loadWorkspace(data.session.user.id);
      setAuthLoading(false);
    });
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) {
        window.setTimeout(() => void loadWorkspace(nextSession.user.id), 0);
      } else {
        setTenant(null);
        setServices([]);
        setProfessionals([]);
        setAppointments([]);
        setPayments([]);
        setBlockedTimes([]);
        setWorkspaceLoading(false);
      }
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [loadWorkspace, supabase]);

  useEffect(() => {
    if (!tenant?.id || !session?.user.id) return;

    const tenantId = tenant.id;

    let active = true;
    let refreshing = false;
    let refreshAgain = false;
    const refresh = async () => {
      if (!active) return;
      if (refreshing) {
        refreshAgain = true;
        return;
      }
      refreshing = true;
      try {
        do {
          refreshAgain = false;
          await refreshWorkspaceData(tenantId);
        } while (active && refreshAgain);
      } catch (caught) {
        if (active) setError(errorMessage(caught, "No se pudieron actualizar los datos."));
      } finally {
        refreshing = false;
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const refreshOnPageShow = () => void refresh();
    const channel = supabase
      .channel(`admin:${tenantId}:workspace-changes`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "appointments", filter: `tenant_id=eq.${tenantId}` },
        () => void refresh(),
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "blocked_times", filter: `tenant_id=eq.${tenantId}` },
        () => void refresh(),
      )
      .subscribe((status, subscriptionError) => {
        console.log("[Realtime /admin]", status);
        if (active && (status === "CHANNEL_ERROR" || status === "TIMED_OUT")) {
          setError(
            `No se pudo mantener la actualización en tiempo real. Se intentará refrescar automáticamente.${subscriptionError?.message ? ` ${subscriptionError.message}` : ""}`,
          );
        }
      });
    void refresh();
    const intervalId = window.setInterval(refreshWhenVisible, 15_000);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshOnPageShow);
    window.addEventListener("pageshow", refreshOnPageShow);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshOnPageShow);
      window.removeEventListener("pageshow", refreshOnPageShow);
      void supabase.removeChannel(channel);
    };
  }, [refreshWorkspaceData, session?.user.id, supabase, tenant?.id]);

  const dates = useMemo(
    () => getDateChoices(tenant?.timezone ?? "America/Argentina/Buenos_Aires"),
    [tenant?.timezone],
  );
  const dateIndex = Math.max(0, dates.findIndex((date) => date.key === selectedDate));
  const dateAppointments = appointments.filter(
    (appointment) => dateKey(appointment.starts_at, tenant?.timezone ?? "America/Argentina/Buenos_Aires") === selectedDate,
  );
  const activeAppointments = dateAppointments.filter((appointment) => isActive(appointment.status));
  const confirmedCount = activeAppointments.filter((appointment) => appointmentStatus(appointment.status) === "confirmed").length;
  const pendingCount = activeAppointments.filter((appointment) => appointmentStatus(appointment.status) === "pending").length;
  const reviewAppointments = dateAppointments.filter((appointment) => appointment.status === "conflicto_revision");
  const balanceSummary = useMemo(() => {
    const range = getBalanceRange(balancePeriod, tenant?.timezone ?? "America/Argentina/Buenos_Aires");
    const includedAppointments = appointments.filter((appointment) =>
      appointment.starts_at >= range.start &&
      appointment.starts_at < range.end &&
      (appointment.status === "confirmado" || appointment.status === "confirmada" || appointment.status === "completado"),
    );
    const paidByAppointment = new Map<string, Record<string, number>>();
    for (const payment of payments) {
      if (payment.status !== "approved") continue;
      const amounts = paidByAppointment.get(payment.appointment_id) ?? {};
      addCurrencyAmount(amounts, payment.currency, payment.amount);
      paidByAppointment.set(payment.appointment_id, amounts);
    }

    const totals: Record<string, number> = {};
    const deposits: Record<string, number> = {};
    const localBalances: Record<string, number> = {};
    const servicesById = new Map<string, BalanceBreakdownItem>();
    const professionalsById = new Map<string, BalanceBreakdownItem>();
    let webCount = 0;
    let manualCount = 0;

    for (const appointment of includedAppointments) {
      const service = services.find((item) => item.id === appointment.service_id);
      const professional = professionals.find((item) => item.id === appointment.professional_id);
      const amount = service?.price ?? 0;
      const currency = service?.currency ?? "ARS";
      const paidAmounts = paidByAppointment.get(appointment.id) ?? {};
      const paidForService = paidAmounts[currency] ?? 0;

      addCurrencyAmount(totals, currency, amount);
      for (const [paidCurrency, paidAmount] of Object.entries(paidAmounts)) {
        addCurrencyAmount(deposits, paidCurrency, paidAmount);
      }
      addCurrencyAmount(localBalances, currency, Math.max(0, amount - paidForService));

      const serviceItem = servicesById.get(appointment.service_id) ?? {
        id: appointment.service_id,
        label: service?.name ?? "Servicio eliminado",
        count: 0,
        amounts: {},
      };
      serviceItem.count += 1;
      addCurrencyAmount(serviceItem.amounts, currency, amount);
      servicesById.set(appointment.service_id, serviceItem);

      const professionalItem = professionalsById.get(appointment.professional_id) ?? {
        id: appointment.professional_id,
        label: professional?.display_name ?? "Profesional eliminado",
        count: 0,
        amounts: {},
      };
      professionalItem.count += 1;
      addCurrencyAmount(professionalItem.amounts, currency, amount);
      professionalsById.set(appointment.professional_id, professionalItem);

      if (appointment.origen === "web") webCount += 1;
      else manualCount += 1;
    }

    const byRevenueDescending = (left: BalanceBreakdownItem, right: BalanceBreakdownItem) => {
      const total = (amounts: Record<string, number>) =>
        Object.values(amounts).reduce((sum, amount) => sum + amount, 0);
      return total(right.amounts) - total(left.amounts) ||
        right.count - left.count ||
        left.label.localeCompare(right.label, "es-AR");
    };

    return {
      count: includedAppointments.length,
      webCount,
      manualCount,
      totals,
      deposits,
      localBalances,
      services: [...servicesById.values()].sort(byRevenueDescending),
      professionals: [...professionalsById.values()].sort(byRevenueDescending),
    };
  }, [appointments, balancePeriod, payments, professionals, services, tenant?.timezone]);
  const manualService = services.find((service) => service.id === manualServiceId && service.is_active);
  const currentManualSlots = useMemo(() => {
    if (!tenant || !manualService || !manualProfessionalId) return [];
    const matches = getAvailableSlots({
      date: manualDate,
      ranges: [{ desde: "09:00", hasta: "18:00" }],
      durationMinutes: manualService.duration_minutes,
      appointments: appointments
        .filter((appointment) => appointment.professional_id === manualProfessionalId)
        .map((appointment) => ({
          starts_at: appointment.starts_at,
          ends_at: appointment.ends_at,
          status: appointment.status,
          expires_at: appointment.expires_at,
        })),
      blockedTimes: blockedTimes.map((blocked) => ({
        tenant_id: blocked.tenant_id,
        professional_id: blocked.professional_id,
        starts_at: blocked.starts_at,
        ends_at: blocked.ends_at,
      })),
      now: new Date(),
      timeZone: tenant.timezone,
      tenantId: tenant.id,
      professionalId: manualProfessionalId,
    });
    const set = new Set(matches.map((slot) => timeLabel(slot.toISOString(), tenant.timezone)));
    return APPOINTMENT_SLOT_TIMES.filter((time) => set.has(time));
  }, [appointments, blockedTimes, manualDate, manualProfessionalId, manualService, tenant]);

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const { error: authError } = await supabase.auth.signInWithPassword({ email, password });
    if (authError) setError(authError.message);
  }

  async function updateStatus(appointment: Appointment, status: "confirmado" | "cancelada") {
    const { error: updateError } = await supabase
      .from("appointments")
      .update({ status })
      .eq("id", appointment.id)
      .eq("tenant_id", tenant?.id ?? "");
    if (updateError) setError(updateError.message);
    else {
      setNotice(`${appointment.customer_name}: ${STATUS_LABELS[appointmentStatus(status)].toLowerCase()}.`);
      if (session) await loadWorkspace(session.user.id);
    }
  }

  async function createManualAppointment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant || !manualService || !manualTime) return;
    setError("");
    const professional = professionals.find((item) => item.id === manualProfessionalId);
    const matchingSlot = getAvailableSlots({
      date: manualDate,
      ranges: [{ desde: "09:00", hasta: "18:00" }],
      durationMinutes: manualService.duration_minutes,
      appointments: appointments
        .filter((appointment) => appointment.professional_id === manualProfessionalId)
        .map((appointment) => ({
          starts_at: appointment.starts_at,
          ends_at: appointment.ends_at,
          status: appointment.status,
          expires_at: appointment.expires_at,
        })),
      blockedTimes: blockedTimes.map((blocked) => ({
        tenant_id: blocked.tenant_id,
        professional_id: blocked.professional_id,
        starts_at: blocked.starts_at,
        ends_at: blocked.ends_at,
      })),
      now: new Date(),
      timeZone: tenant.timezone,
      tenantId: tenant.id,
      professionalId: manualProfessionalId,
    }).find((slot) => timeLabel(slot.toISOString(), tenant.timezone) === manualTime);
    if (!matchingSlot) {
      setError("Ese horario ya no está disponible. Elegí otro.");
      return;
    }
    try {
      const initialState = validateBookingCreation({
        origen: "manual",
        requiere_senia: false,
        cliente_whatsapp: manualPhone.trim() || null,
      }, new Date());
      const { error: insertError } = await supabase.from("appointments").insert({
        tenant_id: tenant.id,
        service_id: manualService.id,
        professional_id: professional?.id ?? "",
        customer_name: manualName.trim(),
        cliente_whatsapp: manualPhone.trim() || null,
        origen: "manual",
        starts_at: matchingSlot.toISOString(),
        ends_at: new Date(matchingSlot.getTime() + manualService.duration_minutes * 60_000).toISOString(),
        status: initialState.status,
      });
      if (insertError) throw new Error(insertError.message);
      setManualOpen(false);
      setManualName("");
      setManualPhone("");
      setManualTime("");
      setNotice(`Turno confirmado para ${manualName.trim()}.`);
      setSelectedDate(manualDate);
      await loadWorkspace(session!.user.id);
    } catch (caught) {
      setError(errorMessage(caught, "No se pudo guardar el turno."));
    }
  }

  async function addService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    const { error: insertError } = await supabase.from("services").insert({
      tenant_id: tenant.id,
      name: serviceName.trim(),
      duration_minutes: Number(serviceDuration),
      price: Number(servicePrice),
      currency: "ARS",
      sort_order: services.length,
    });
    if (insertError) setError(insertError.message);
    else {
      setServiceName("");
      setServiceDuration("30");
      setServicePrice("");
      setNotice("Servicio agregado.");
      if (session) await loadWorkspace(session.user.id);
    }
  }

  async function saveService(event: FormEvent<HTMLFormElement>, service: Service) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const { error: updateError } = await supabase.from("services").update({
      name: String(values.get("name")).trim(),
      duration_minutes: Number(values.get("duration")),
      price: Number(values.get("price")),
    }).eq("id", service.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function toggleService(service: Service) {
    const { error: updateError } = await supabase.from("services")
      .update({ is_active: !service.is_active }).eq("id", service.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function addProfessional(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    const values = new FormData(event.currentTarget);
    const displayName = String(values.get("name")).trim();
    const slotDurationMinutes = Number(values.get("slot_duration_minutes"));
    if (
      !displayName ||
      !Number.isInteger(slotDurationMinutes) ||
      slotDurationMinutes < 10 ||
      slotDurationMinutes > 180
    ) {
      setError("Ingresá una duración de turno entera entre 10 y 180 minutos.");
      return;
    }
    const { error: insertError } = await supabase.from("professionals").insert({
      tenant_id: tenant.id,
      display_name: displayName,
      slot_duration_minutes: slotDurationMinutes,
      sort_order: professionals.length,
    });
    if (insertError) setError(insertError.message);
    else {
      setNewProfessionalName("");
      setNewProfessionalSlotDuration("30");
      setNotice("Profesional agregado.");
      if (session) await loadWorkspace(session.user.id);
    }
  }

  async function saveProfessional(event: FormEvent<HTMLFormElement>, professional: Professional) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const slotDurationMinutes = Number(values.get("slot_duration_minutes"));
    if (
      !Number.isInteger(slotDurationMinutes) ||
      slotDurationMinutes < 10 ||
      slotDurationMinutes > 180
    ) {
      setError("Ingresá una duración de turno entera entre 10 y 180 minutos.");
      return;
    }
    const { error: updateError } = await supabase.from("professionals").update({
      display_name: String(values.get("name")).trim(),
      slot_duration_minutes: slotDurationMinutes,
    }).eq("id", professional.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function toggleProfessional(professional: Professional) {
    const { error: updateError } = await supabase.from("professionals")
      .update({ is_active: !professional.is_active }).eq("id", professional.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function createBlockedTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    try {
      const start = localInstant(blockDate, blockStart, tenant.timezone);
      const end = localInstant(blockDate, blockEnd, tenant.timezone);
      if (end <= start) throw new Error("El horario de fin debe ser posterior al de inicio.");
      const { error: insertError } = await supabase.from("blocked_times").insert({
        tenant_id: tenant.id,
        professional_id: blockProfessionalId || null,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        kind: "bloqueo_manual",
        description: blockDescription.trim() || null,
      });
      if (insertError) throw new Error(insertError.message);
      setBlockDescription("");
      setNotice("Bloqueo agregado.");
      if (session) await loadWorkspace(session.user.id);
    } catch (caught) {
      setError(errorMessage(caught, "No se pudo crear el bloqueo."));
    }
  }

  async function deleteBlockedTime(block: BlockedTime) {
    const { error: deleteError } = await supabase.from("blocked_times").delete().eq("id", block.id);
    if (deleteError) setError(deleteError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function signOut() {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(signOutError.message);
  }

  async function updateTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    const values = new FormData(event.currentTarget);
    const name = String(values.get("name")).trim();
    const slug = slugify(String(values.get("slug")));
    const { data, error: updateError } = await supabase
      .from("tenants")
      .update({ name, slug })
      .eq("id", tenant.id)
      .select("*")
      .single();
    if (updateError) setError(updateError.message);
    else {
      setTenant(data);
      setNotice("Datos del negocio actualizados.");
    }
  }

  if (authLoading || workspaceLoading) {
    return <main className="agenda-page"><div className="agenda-main">Cargando agenda…</div></main>;
  }

  if (!session) {
    return (
      <main className="agenda-page">
        <section className="manual-modal auth-panel">
          <header className="manual-modal-header"><div><span className="manual-modal-eyebrow">VENTIFAI</span><h1>Iniciar sesión</h1></div></header>
          <form onSubmit={submitAuth}>
            <label className="manual-field"><span>Email</span><input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
            <label className="manual-field"><span>Contraseña</span><input required minLength={8} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
            {error && <p className="manual-form-error" role="alert">{error}</p>}
            <button className="manual-save-button" type="submit">Iniciar sesión</button>
          </form>
          <p className="auth-contact">¿Querés activar tu agenda? Contactá a Ventifai para solicitar tu acceso.</p>
        </section>
      </main>
    );
  }

  if (!tenant) {
    return <main className="agenda-page"><div className="agenda-main">Redirigiendo a la configuración…</div></main>;
  }

  if (!tenant.activo) {
    return (
      <main className="agenda-page">
        <section className="account-paused">
          <span className="manual-modal-eyebrow">VENTIFAI · {tenant.name}</span>
          <h1>Cuenta temporalmente pausada</h1>
          <p>Tu agenda está pausada. Contactate con Ventifai para regularizar el abono y volver a recibir turnos.</p>
          <button className="manual-save-button" type="button" onClick={() => void signOut()}>Cerrar sesión</button>
        </section>
      </main>
    );
  }

  const selectedDateLabel = dates.find((date) => date.key === selectedDate)?.label ?? "Hoy";

  return (
    <main className="agenda-page">
      <header className="agenda-header">
        <div className="agenda-header-inner">
          <a className="agenda-brand" href="/admin" aria-label="Ventifai, agenda">
            <span className="agenda-brand-mark"><i /><i /><i /></span><span>ventifai</span><span className="agenda-brand-divider" /><span className="agenda-brand-section">{activeTab === "agenda" ? "Agenda" : "Balance"}</span>
          </a>
          <div className="agenda-header-right"><span className="agenda-live"><i /> {tenant.name}</span><button className="agenda-profile" type="button" onClick={() => void signOut()} aria-label="Cerrar sesión">{session.user.email?.charAt(0).toUpperCase()}</button></div>
        </div>
      </header>

      <div className="agenda-main">
        <section className="agenda-welcome">
          <div><div className="agenda-eyebrow"><span>{tenant.name.toLocaleUpperCase("es-AR")}</span><i /> PANEL DEL NEGOCIO</div><h1>{activeTab === "agenda" ? "Tu agenda, en orden." : "Tus números, claros."}</h1><p>{activeTab === "agenda" ? "Gestioná las reservas, servicios y profesionales de tu negocio." : "Consultá la facturación de tus turnos confirmados y completados."}</p></div>
          {activeTab === "agenda" && <div className="agenda-welcome-actions"><button className="agenda-add-button" type="button" onClick={() => setManualOpen(true)}><span>＋</span> Turno manual</button></div>}
        </section>

        <nav className="admin-tabs" role="tablist" aria-label="Secciones del panel">
          <button id="admin-agenda-tab" role="tab" type="button" aria-selected={activeTab === "agenda"} aria-controls="admin-agenda-panel" onClick={() => setActiveTab("agenda")}>Agenda</button>
          <button id="admin-balance-tab" role="tab" type="button" aria-selected={activeTab === "balance"} aria-controls="admin-balance-panel" onClick={() => setActiveTab("balance")}>Balance</button>
        </nav>

        {error && <div className="agenda-storage-error" role="alert">{error}<button type="button" onClick={() => setError("")}>×</button></div>}
        {notice && <div className="agenda-toast" role="status"><span>✓</span>{notice}<button type="button" aria-label="Cerrar aviso" onClick={() => setNotice("")}>×</button></div>}

        <section className="admin-tab-panel" id="admin-agenda-panel" role="tabpanel" aria-labelledby="admin-agenda-tab" hidden={activeTab !== "agenda"}>
          {reviewAppointments.length > 0 && <div className="agenda-review-alert" role="alert"><strong>{reviewAppointments.length} reserva(s) requieren revisión.</strong><span>Revisá el pago y la disponibilidad antes de confirmar.</span></div>}

          <section className="agenda-overview" aria-label="Resumen de turnos">
            <div className="agenda-overview-card"><span className="overview-icon overview-icon-violet">▦</span><span><small>Turnos del día</small><strong>{activeAppointments.length}</strong></span><span className="overview-note">en agenda</span></div>
            <div className="agenda-overview-card"><span className="overview-icon overview-icon-green">✓</span><span><small>Confirmados</small><strong>{confirmedCount}</strong></span><span className="overview-note">confirmados</span></div>
            <div className="agenda-overview-card"><span className="overview-icon overview-icon-amber">◷</span><span><small>Pendientes</small><strong>{pendingCount}</strong></span><span className="overview-note">por confirmar</span></div>
          </section>

          <section className="agenda-toolbar"><div className="agenda-day-heading"><div className="agenda-calendar-icon">▣</div><div><h2>Agenda diaria</h2><p>Reservas y turnos de tu negocio</p></div></div><div className="agenda-date-nav"><button type="button" className="agenda-date-arrow" aria-label="Día anterior" onClick={() => { if (dates[dateIndex - 1]) setSelectedDate(dates[dateIndex - 1].key); }} disabled={dateIndex === 0}>‹</button><strong>{selectedDateLabel}</strong><button type="button" className="agenda-date-arrow" aria-label="Día siguiente" onClick={() => { if (dates[dateIndex + 1]) setSelectedDate(dates[dateIndex + 1].key); }} disabled={dateIndex === dates.length - 1}>›</button></div></section>
          <nav className="agenda-date-list" aria-label="Elegir día">{dates.map((date) => <button className={`agenda-date-chip${selectedDate === date.key ? " selected" : ""}`} key={date.key} type="button" onClick={() => setSelectedDate(date.key)} aria-pressed={selectedDate === date.key}><span>{date.weekday}</span><strong>{date.day}</strong></button>)}</nav>
          <div className="agenda-list-heading"><span>HORARIO</span><span>DETALLE DEL TURNO</span><span>ESTADO</span><span>ACCIONES</span></div>
          <section className="agenda-appointments" aria-label="Turnos del día">
            {dateAppointments.map((appointment) => {
              const status = appointmentStatus(appointment.status);
              const service = services.find((item) => item.id === appointment.service_id);
              const professional = professionals.find((item) => item.id === appointment.professional_id);
              const initials = appointment.customer_name.split(/\s+/).map((part) => part[0]).slice(0, 2).join("").toUpperCase();
              const phone = appointment.cliente_whatsapp?.replace(/\D/g, "");
              return (
                <article className={`appointment-card status-${status}`} key={appointment.id}>
                  <div className="appointment-time"><strong>{timeLabel(appointment.starts_at, tenant.timezone)}</strong><span>{Math.round((new Date(appointment.ends_at).getTime() - new Date(appointment.starts_at).getTime()) / 60000)} min</span></div>
                  <div className="appointment-customer"><div className="customer-avatar">{initials}</div><div className="customer-details"><strong>{appointment.customer_name}</strong><span>{service?.name ?? "Servicio eliminado"} <i /> {professional?.display_name ?? "Profesional eliminado"}</span><small>{service ? new Intl.NumberFormat("es-AR", { style: "currency", currency: service.currency, maximumFractionDigits: 0 }).format(service.price) : ""}</small></div></div>
                  <div className="appointment-status"><span className={`status-pill status-pill-${status}`}><i />{STATUS_LABELS[status]}</span><small>{appointment.origen === "web" ? "Reserva web" : "Turno manual"}</small></div>
                  <div className="appointment-actions">{phone ? <a className="whatsapp-link" href={`https://wa.me/${phone}`} target="_blank" rel="noreferrer"><span className="whatsapp-mark">◉</span> Avisar por WhatsApp</a> : <span className="walk-in-label">Sin WhatsApp</span>}<div className="appointment-action-buttons"><button className="action-confirm" type="button" disabled={status === "confirmed" || status === "cancelled"} onClick={() => void updateStatus(appointment, "confirmado")}><span>✓</span> Confirmar</button><button className="action-cancel" type="button" disabled={status === "cancelled"} onClick={() => void updateStatus(appointment, "cancelada")}><span>×</span> Cancelar</button></div></div>
                </article>
              );
            })}
            {dateAppointments.length === 0 && <div className="agenda-empty"><span>▦</span><strong>No hay turnos para este día</strong><small>Cuando alguien reserve, vas a verlo en esta agenda.</small></div>}
          </section>

          <section className="business-management">
            <h2>Tu negocio</h2>
            <div className="management-grid">
            <section className="management-card"><h3>Datos públicos</h3><form className="tenant-settings" onSubmit={(event) => void updateTenant(event)}><label>Nombre<input name="name" required maxLength={120} defaultValue={tenant.name} /></label><label>Enlace público<input name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" defaultValue={tenant.slug} /></label><button type="submit">Guardar negocio</button><a href={`/${tenant.slug}`} target="_blank" rel="noreferrer">Ver página pública ↗</a></form></section>
            <TenantGalleryManager key={tenant.id} tenantId={tenant.id} />
            <section className="management-card"><h3>Servicios</h3>{services.map((service) => <form className="management-row" key={service.id} onSubmit={(event) => void saveService(event, service)}><input name="name" aria-label="Nombre del servicio" required defaultValue={service.name} /><input name="duration" aria-label="Duración en minutos" type="number" min="5" required defaultValue={service.duration_minutes} /><input name="price" aria-label="Precio" type="number" min="0" required defaultValue={service.price} /><button type="submit">Guardar</button><button type="button" onClick={() => void toggleService(service)}>{service.is_active ? "Pausar" : "Activar"}</button></form>)}<form className="management-add" onSubmit={(event) => void addService(event)}><input required aria-label="Nuevo servicio" placeholder="Servicio" value={serviceName} onChange={(event) => setServiceName(event.target.value)} /><input required type="number" min="5" aria-label="Duración" value={serviceDuration} onChange={(event) => setServiceDuration(event.target.value)} /><input required type="number" min="0" aria-label="Precio" placeholder="$" value={servicePrice} onChange={(event) => setServicePrice(event.target.value)} /><button type="submit">＋ Agregar</button></form></section>
            <section className="management-card"><h3>Profesionales</h3>{professionals.map((professional) => <form className="management-row" key={professional.id} onSubmit={(event) => void saveProfessional(event, professional)}><input name="name" aria-label="Nombre del profesional" required defaultValue={professional.display_name} /><label className="professional-slot-duration"><span>Duración (min)</span><input name="slot_duration_minutes" aria-label="Duración promedio del turno en minutos" type="number" min="10" max="180" step="1" required defaultValue={professional.slot_duration_minutes} /></label><span>{professional.is_active ? "Activo" : "Inactivo"}</span><button type="submit">Guardar</button><button type="button" onClick={() => void toggleProfessional(professional)}>{professional.is_active ? "Pausar" : "Activar"}</button></form>)}<small className="professional-duration-help">La grilla de horarios del cliente se arma automáticamente con este intervalo.</small><form className="management-add" onSubmit={(event) => void addProfessional(event)}><input required aria-label="Nuevo profesional" name="name" placeholder="Nombre" value={newProfessionalName} onChange={(event) => setNewProfessionalName(event.target.value)} /><label className="professional-slot-duration"><span>Duración promedio del turno (minutos)</span><input name="slot_duration_minutes" aria-label="Duración promedio del turno en minutos" type="number" min="10" max="180" step="1" required value={newProfessionalSlotDuration} onChange={(event) => setNewProfessionalSlotDuration(event.target.value)} /></label><button type="submit">＋ Agregar</button></form></section>
            <section className="management-card"><h3>Bloquear horarios</h3><form className="management-add block-form" onSubmit={(event) => void createBlockedTime(event)}><select aria-label="Profesional" value={blockProfessionalId} onChange={(event) => setBlockProfessionalId(event.target.value)}><option value="">Todo el negocio</option>{professionals.filter((item) => item.is_active).map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}</select><input required type="date" aria-label="Fecha" value={blockDate} onChange={(event) => setBlockDate(event.target.value)} /><input required type="time" aria-label="Desde" value={blockStart} onChange={(event) => setBlockStart(event.target.value)} /><input required type="time" aria-label="Hasta" value={blockEnd} onChange={(event) => setBlockEnd(event.target.value)} /><input aria-label="Descripción" placeholder="Motivo (opcional)" value={blockDescription} onChange={(event) => setBlockDescription(event.target.value)} /><button type="submit">Agregar bloqueo</button></form>{blockedTimes.map((block) => <div className="management-row" key={block.id}><span>{new Date(block.starts_at).toLocaleDateString("es-AR", { timeZone: tenant.timezone })} · {timeLabel(block.starts_at, tenant.timezone)}–{timeLabel(block.ends_at, tenant.timezone)}{block.description ? ` · ${block.description}` : ""}</span><button type="button" onClick={() => void deleteBlockedTime(block)}>Eliminar</button></div>)}</section>
            </div>
          </section>
        </section>

        <section className="balance-panel admin-tab-panel" id="admin-balance-panel" role="tabpanel" aria-labelledby="admin-balance-tab" hidden={activeTab !== "balance"}>
          <header className="balance-heading">
            <div><h2>Balance del negocio</h2><p>Turnos confirmados y completados</p></div>
            <div className="balance-period" role="group" aria-label="Período del balance">
              {([
                ["today", "Hoy"],
                ["week", "Semana"],
                ["month", "Mes"],
              ] as const).map(([period, label]) => (
                <button key={period} type="button" aria-pressed={balancePeriod === period} className={balancePeriod === period ? "selected" : ""} onClick={() => setBalancePeriod(period)}>{label}</button>
              ))}
            </div>
          </header>

          <section className="balance-summary" aria-label="Resumen de facturación">
            <article className="balance-card balance-card-revenue"><span>Total facturado</span><strong>{formatCurrencyTotals(balanceSummary.totals)}</strong><small>Según el precio actual de los servicios</small></article>
            <article className="balance-card"><span>Cantidad de turnos</span><strong>{balanceSummary.count}</strong><small>{balanceSummary.webCount} web · {balanceSummary.manualCount} manuales</small></article>
            <article className="balance-card balance-card-payment"><span>Señas vs. saldo en el local</span><div><small>Señas cobradas</small><strong>{formatCurrencyTotals(balanceSummary.deposits)}</strong></div><div><small>Saldo en el local</small><strong>{formatCurrencyTotals(balanceSummary.localBalances)}</strong></div></article>
          </section>

          <div className="balance-breakdowns">
            <section className="balance-list-card" aria-labelledby="balance-services-heading">
              <h3 id="balance-services-heading">Por servicio</h3>
              {balanceSummary.services.length > 0 ? <ol>{balanceSummary.services.map((item) => <li key={item.id}><strong>{item.label}</strong><span>{item.count} {item.count === 1 ? "turno" : "turnos"} — {formatCurrencyTotals(item.amounts)}</span></li>)}</ol> : <p className="balance-empty">No hay turnos para este período.</p>}
            </section>
            <section className="balance-list-card" aria-labelledby="balance-professionals-heading">
              <h3 id="balance-professionals-heading">Por profesional</h3>
              {balanceSummary.professionals.length > 0 ? <ol>{balanceSummary.professionals.map((item) => <li key={item.id}><strong>{item.label}</strong><span>{item.count} {item.count === 1 ? "turno" : "turnos"} — {formatCurrencyTotals(item.amounts)}</span></li>)}</ol> : <p className="balance-empty">No hay turnos para este período.</p>}
            </section>
          </div>
        </section>

        <footer className="agenda-footer"><span>© Ventifai <i /> Tu negocio, siempre en orden.</span><span>{tenant.name} <i /> {tenant.slug}</span></footer>
      </div>

      {manualOpen && (
        <div className="manual-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setManualOpen(false); }}>
          <section className="manual-modal" role="dialog" aria-modal="true" aria-labelledby="manual-modal-title">
            <header className="manual-modal-header"><div><span className="manual-modal-eyebrow">NUEVA RESERVA</span><h2 id="manual-modal-title">Turno manual</h2></div><button type="button" aria-label="Cerrar" className="manual-modal-close" onClick={() => setManualOpen(false)}>×</button></header>
            <form onSubmit={(event) => void createManualAppointment(event)}>
              <label className="manual-field"><span>Nombre del cliente</span><input autoFocus required maxLength={120} value={manualName} onChange={(event) => setManualName(event.target.value)} /></label>
              <label className="manual-field"><span>WhatsApp (opcional)</span><input type="tel" value={manualPhone} onChange={(event) => setManualPhone(event.target.value)} /></label>
              <label className="manual-field"><span>Servicio</span><select required value={manualServiceId} onChange={(event) => { setManualServiceId(event.target.value); setManualTime(""); }}>{services.filter((item) => item.is_active).map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label>
              <label className="manual-field"><span>Profesional</span><select required value={manualProfessionalId} onChange={(event) => { setManualProfessionalId(event.target.value); setManualTime(""); }}>{professionals.filter((item) => item.is_active).map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}</select></label>
              <div className="manual-date-time"><label className="manual-field"><span>Fecha</span><select value={manualDate} onChange={(event) => { setManualDate(event.target.value); setManualTime(""); }}>{dates.map((date) => <option key={date.key} value={date.key}>{date.label}</option>)}</select></label><label className="manual-field"><span>Horario</span><select required value={manualTime} onChange={(event) => setManualTime(event.target.value)} disabled={currentManualSlots.length === 0}><option value="">Elegir</option>{currentManualSlots.map((time) => <option key={time} value={time}>{time}</option>)}</select></label></div>
              {error && <p className="manual-form-error" role="alert">{error}</p>}
              <div className="manual-modal-actions"><button type="button" className="manual-cancel-button" onClick={() => setManualOpen(false)}>Cancelar</button><button type="submit" className="manual-save-button" disabled={!manualTime}>Confirmar turno</button></div>
            </form>
          </section>
        </div>
      )}
    </main>
  );
}
