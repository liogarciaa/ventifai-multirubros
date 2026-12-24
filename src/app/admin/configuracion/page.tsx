"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { Session } from "@supabase/supabase-js";
import { createClient } from "../../../lib/supabase/client";
import type { Database, Json } from "../../../lib/supabase/database.types";
import {
  calculateDepositAmount,
  type DepositType,
} from "../../../features/payments/schemas/deposit";
import AdminAccountMenu from "../account-menu";
import TenantGalleryManager from "../tenant-gallery-manager";

type Tenant = Database["public"]["Tables"]["tenants"]["Row"];
type Service = Database["public"]["Tables"]["services"]["Row"];
type Professional = Database["public"]["Tables"]["professionals"]["Row"];
type BlockedTime = Database["public"]["Tables"]["blocked_times"]["Row"];
type WorkingHour = Database["public"]["Tables"]["professional_working_hours"]["Row"];
type WorkingHourDraft = Pick<WorkingHour, "weekday" | "start_time" | "end_time">;
type MercadoPagoStatus = {
  connected: boolean;
  mpUserId: string | null;
  connectedAt: string | null;
};

const WEEKDAYS = [
  "Domingo",
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
];

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function timeLabel(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function localDateKey(timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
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
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(result);
  if (formatted !== time) {
    throw new Error("La hora local seleccionada no existe por un cambio horario.");
  }
  return result;
}

function normalizeHours(rows: WorkingHour[]): WorkingHourDraft[] {
  return rows.map((row) => ({
    weekday: row.weekday,
    start_time: row.start_time.slice(0, 5),
    end_time: row.end_time.slice(0, 5),
  }));
}

function validateWorkingHours(rows: WorkingHourDraft[]) {
  for (const weekday of WEEKDAYS.keys()) {
    const dayRanges = rows
      .filter((row) => row.weekday === weekday)
      .sort((left, right) => left.start_time.localeCompare(right.start_time));
    for (let index = 0; index < dayRanges.length; index += 1) {
      const range = dayRanges[index];
      if (
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(range.start_time) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(range.end_time) ||
        range.end_time <= range.start_time
      ) {
        return `${WEEKDAYS[weekday]}: cada rango debe terminar después de comenzar.`;
      }
      if (index > 0 && dayRanges[index - 1].end_time > range.start_time) {
        return `${WEEKDAYS[weekday]}: los rangos no pueden superponerse.`;
      }
    }
  }
  return "";
}

function parseDepositType(value: FormDataEntryValue | null): DepositType | null {
  return value === "none" || value === "fixed" || value === "percentage"
    ? value
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function AdminConfigurationPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [tenant, setTenant] = useState<Tenant | null>(null);
  const [role, setRole] = useState("");
  const [services, setServices] = useState<Service[]>([]);
  const [professionals, setProfessionals] = useState<Professional[]>([]);
  const [blockedTimes, setBlockedTimes] = useState<BlockedTime[]>([]);
  const [workingHoursDrafts, setWorkingHoursDrafts] = useState<Record<string, WorkingHourDraft[]>>({});
  const [savedWorkingHours, setSavedWorkingHours] = useState<Record<string, WorkingHourDraft[]>>({});
  const [selectedHoursProfessionalId, setSelectedHoursProfessionalId] = useState("");
  const [loading, setLoading] = useState(true);
  const [hoursLoadingError, setHoursLoadingError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [serviceName, setServiceName] = useState("");
  const [serviceDuration, setServiceDuration] = useState("30");
  const [servicePrice, setServicePrice] = useState("");
  const [newDepositType, setNewDepositType] = useState<DepositType>("none");
  const [newDepositValue, setNewDepositValue] = useState("0");
  const [newProfessionalName, setNewProfessionalName] = useState("");
  const [newProfessionalSlotDuration, setNewProfessionalSlotDuration] = useState("30");
  const [blockProfessionalId, setBlockProfessionalId] = useState("");
  const [blockDate, setBlockDate] = useState("");
  const [blockStart, setBlockStart] = useState("09:00");
  const [blockEnd, setBlockEnd] = useState("10:00");
  const [blockDescription, setBlockDescription] = useState("");
  const [savingHoursId, setSavingHoursId] = useState<string | null>(null);
  const [mercadoPagoStatus, setMercadoPagoStatus] =
    useState<MercadoPagoStatus>({
      connected: false,
      mpUserId: null,
      connectedAt: null,
    });
  const [mercadoPagoLoading, setMercadoPagoLoading] = useState(false);
  const [mercadoPagoBusy, setMercadoPagoBusy] = useState(false);
  const [mercadoPagoError, setMercadoPagoError] = useState("");

  const loadMercadoPagoStatus = useCallback(async (tenantId: string) => {
    setMercadoPagoLoading(true);
    setMercadoPagoError("");
    try {
      const response = await fetch(
        `/api/mp/status?tenant_id=${encodeURIComponent(tenantId)}`,
        { cache: "no-store" },
      );
      const result: unknown = await response.json();
      if (!response.ok || !isRecord(result)) {
        throw new Error(
          isRecord(result) && typeof result.error === "string"
            ? result.error
            : "No se pudo consultar la conexión de Mercado Pago.",
        );
      }
      if (
        typeof result.connected !== "boolean" ||
        (result.mpUserId !== null && typeof result.mpUserId !== "string") ||
        (result.connectedAt !== null && typeof result.connectedAt !== "string")
      ) {
        throw new Error("La respuesta de conexión de Mercado Pago no es válida.");
      }
      setMercadoPagoStatus({
        connected: result.connected,
        mpUserId: result.mpUserId,
        connectedAt: result.connectedAt,
      });
    } catch (statusError) {
      setMercadoPagoError(
        statusError instanceof Error
          ? statusError.message
          : "No se pudo consultar la conexión de Mercado Pago.",
      );
    } finally {
      setMercadoPagoLoading(false);
    }
  }, []);

  const loadWorkspace = useCallback(async (userId: string) => {
    setError("");
    const memberships = await supabase
      .from("tenant_memberships")
      .select("tenant_id, role")
      .eq("user_id", userId)
      .order("created_at")
      .limit(1);
    if (memberships.error) {
      setError(memberships.error.message);
      setLoading(false);
      return;
    }
    const membership = memberships.data[0];
    if (!membership) {
      router.replace("/admin/onboarding");
      setLoading(false);
      return;
    }

    setRole(membership.role);
    const [tenantResult, servicesResult, professionalsResult, blocksResult, hoursResult] =
      await Promise.all([
        supabase.from("tenants").select("*").eq("id", membership.tenant_id).maybeSingle(),
        supabase.from("services").select("*").eq("tenant_id", membership.tenant_id).order("sort_order"),
        supabase.from("professionals").select("*").eq("tenant_id", membership.tenant_id).order("sort_order"),
        supabase.from("blocked_times").select("*").eq("tenant_id", membership.tenant_id).order("starts_at"),
        supabase
          .from("professional_working_hours")
          .select("*")
          .eq("tenant_id", membership.tenant_id)
          .order("weekday")
          .order("start_time"),
      ]);

    const failed = [tenantResult, servicesResult, professionalsResult, blocksResult]
      .find((result) => result.error);
    if (failed?.error) {
      setError(failed.error.message);
      setLoading(false);
      return;
    }
    const loadedTenant = tenantResult.data;
    if (!loadedTenant) {
      router.replace("/admin/onboarding");
      setLoading(false);
      return;
    }

    const nextProfessionals = professionalsResult.data ?? [];
    const nextHours = hoursResult.data ?? [];
    const hoursByProfessional = Object.fromEntries(
      nextProfessionals.map((person) => [
        person.id,
        normalizeHours(nextHours.filter((hour) => hour.professional_id === person.id)),
      ]),
    );
    setTenant(loadedTenant);
    void loadMercadoPagoStatus(loadedTenant.id);
    setServices(servicesResult.data ?? []);
    setProfessionals(nextProfessionals);
    setBlockedTimes(blocksResult.data ?? []);
    setWorkingHoursDrafts(hoursByProfessional);
    setSavedWorkingHours(hoursByProfessional);
    setSelectedHoursProfessionalId((current) =>
      nextProfessionals.some((person) => person.id === current)
        ? current
        : (nextProfessionals.find((person) => person.is_active) ?? nextProfessionals[0])?.id ?? ""
    );
    setHoursLoadingError(hoursResult.error?.message ?? "");
    setBlockDate((current) => current || localDateKey(loadedTenant.timezone));
    setLoading(false);
  }, [loadMercadoPagoStatus, router, supabase]);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) setError(sessionError.message);
      setSession(data.session);
      if (data.session) void loadWorkspace(data.session.user.id);
      else setLoading(false);
    });
    const { data: authListener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) {
        window.setTimeout(() => void loadWorkspace(nextSession.user.id), 0);
      } else {
        setTenant(null);
        setLoading(false);
      }
    });
    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [loadWorkspace, supabase]);

  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("mp");
    if (!result) return;
    if (result === "connected") {
      setNotice("Cuenta de Mercado Pago conectada.");
      if (tenant) void loadMercadoPagoStatus(tenant.id);
    } else if (result === "cancelled") {
      setNotice("Se canceló la conexión con Mercado Pago.");
    } else {
      setError("No se pudo conectar Mercado Pago. Revisá la configuración e intentá de nuevo.");
    }
    router.replace("/admin/configuracion");
  }, [loadMercadoPagoStatus, router, tenant]);

  async function signOut() {
    const { error: signOutError } = await supabase.auth.signOut();
    if (signOutError) setError(signOutError.message);
  }

  async function disconnectMercadoPago() {
    if (!tenant || !window.confirm("¿Desconectar la cuenta de Mercado Pago?")) return;
    setMercadoPagoBusy(true);
    setMercadoPagoError("");
    try {
      const response = await fetch("/api/mp/disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tenant.id }),
      });
      const result: unknown = await response.json();
      if (!response.ok) {
        throw new Error(
          isRecord(result) && typeof result.error === "string"
            ? result.error
            : "No se pudo desconectar Mercado Pago.",
        );
      }
      setMercadoPagoStatus({
        connected: false,
        mpUserId: null,
        connectedAt: null,
      });
      setNotice("Cuenta de Mercado Pago desconectada.");
    } catch (disconnectError) {
      setMercadoPagoError(
        disconnectError instanceof Error
          ? disconnectError.message
          : "No se pudo desconectar Mercado Pago.",
      );
    } finally {
      setMercadoPagoBusy(false);
    }
  }

  async function updateTenant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    setError("");
    const values = new FormData(event.currentTarget);
    const { data, error: updateError } = await supabase
      .from("tenants")
      .update({
        name: String(values.get("name")).trim(),
        slug: slugify(String(values.get("slug"))),
      })
      .eq("id", tenant.id)
      .select("*")
      .single();
    if (updateError) setError(updateError.message);
    else {
      setTenant(data);
      setNotice("Datos del negocio actualizados.");
    }
  }

  async function addService(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    setError("");
    const price = Number(servicePrice);
    const depositValue =
      newDepositType === "none" ? 0 : Number(newDepositValue);
    try {
      calculateDepositAmount(price, newDepositType, depositValue);
    } catch (depositError) {
      setError(
        depositError instanceof Error
          ? depositError.message
          : "La configuración de la seña no es válida.",
      );
      return;
    }
    const { error: insertError } = await supabase.from("services").insert({
      tenant_id: tenant.id,
      name: serviceName.trim(),
      duration_minutes: Number(serviceDuration),
      price,
      currency: "ARS",
      deposit_type: newDepositType,
      deposit_value: depositValue,
      sort_order: services.length,
    });
    if (insertError) setError(insertError.message);
    else {
      setServiceName("");
      setServiceDuration("30");
      setServicePrice("");
      setNewDepositType("none");
      setNewDepositValue("0");
      setNotice("Servicio agregado.");
      if (session) await loadWorkspace(session.user.id);
    }
  }

  async function saveService(event: FormEvent<HTMLFormElement>, service: Service) {
    event.preventDefault();
    setError("");
    const values = new FormData(event.currentTarget);
    const depositType = parseDepositType(values.get("deposit_type"));
    const price = Number(values.get("price"));
    const depositValue =
      depositType === "none" ? 0 : Number(values.get("deposit_value"));
    if (!depositType) {
      setError("Elegí una configuración válida para la seña.");
      return;
    }
    try {
      calculateDepositAmount(price, depositType, depositValue);
    } catch (depositError) {
      setError(
        depositError instanceof Error
          ? depositError.message
          : "La configuración de la seña no es válida.",
      );
      return;
    }
    const { error: updateError } = await supabase.from("services").update({
      name: String(values.get("name")).trim(),
      duration_minutes: Number(values.get("duration")),
      price,
      deposit_type: depositType,
      deposit_value: depositValue,
    }).eq("id", service.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function toggleService(service: Service) {
    setError("");
    const { error: updateError } = await supabase.from("services")
      .update({ is_active: !service.is_active }).eq("id", service.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function addProfessional(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    const displayName = newProfessionalName.trim();
    const slotDurationMinutes = Number(newProfessionalSlotDuration);
    if (
      !displayName ||
      !Number.isInteger(slotDurationMinutes) ||
      slotDurationMinutes < 10 ||
      slotDurationMinutes > 180
    ) {
      setError("Ingresá una duración de turno entera entre 10 y 180 minutos.");
      return;
    }
    setError("");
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
    setError("");
    const { error: updateError } = await supabase.from("professionals").update({
      display_name: String(values.get("name")).trim(),
      slot_duration_minutes: slotDurationMinutes,
    }).eq("id", professional.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  async function toggleProfessional(professional: Professional) {
    setError("");
    const { error: updateError } = await supabase.from("professionals")
      .update({ is_active: !professional.is_active }).eq("id", professional.id);
    if (updateError) setError(updateError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  function editWorkingHour(
    professionalId: string,
    index: number,
    field: "start_time" | "end_time",
    value: string,
  ) {
    setWorkingHoursDrafts((current) => ({
      ...current,
      [professionalId]: current[professionalId].map((range, rangeIndex) =>
        rangeIndex === index ? { ...range, [field]: value } : range
      ),
    }));
  }

  function addWorkingRange(professionalId: string, weekday: number) {
    const current = workingHoursDrafts[professionalId] ?? [];
    const dayRanges = current
      .filter((range) => range.weekday === weekday)
      .sort((left, right) => left.start_time.localeCompare(right.start_time));
    const start = dayRanges.length > 0 ? dayRanges[dayRanges.length - 1].end_time : "09:00";
    const [hours, minutes] = start.split(":").map(Number);
    const startMinute = hours * 60 + minutes;
    const endMinute = Math.min(startMinute + 240, 23 * 60 + 59);
    if (endMinute <= startMinute) {
      setError(`${WEEKDAYS[weekday]} ya no tiene espacio para agregar otro rango.`);
      return;
    }
    const end = `${String(Math.floor(endMinute / 60)).padStart(2, "0")}:${String(endMinute % 60).padStart(2, "0")}`;
    setWorkingHoursDrafts((drafts) => ({
      ...drafts,
      [professionalId]: [
        ...(drafts[professionalId] ?? []),
        { weekday, start_time: start, end_time: end },
      ],
    }));
    setError("");
  }

  function removeWorkingRange(professionalId: string, index: number) {
    setWorkingHoursDrafts((current) => ({
      ...current,
      [professionalId]: current[professionalId].filter((_, rangeIndex) => rangeIndex !== index),
    }));
  }

  function discardWorkingHours(professional: Professional) {
    if (!window.confirm(`¿Descartar los cambios sin guardar de ${professional.display_name}?`)) return;
    setWorkingHoursDrafts((current) => ({
      ...current,
      [professional.id]: savedWorkingHours[professional.id] ?? [],
    }));
  }

  async function saveWorkingHours(professional: Professional) {
    if (!tenant) return;
    const rows = workingHoursDrafts[professional.id] ?? [];
    const validationError = validateWorkingHours(rows);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError("");
    setNotice("");
    setSavingHoursId(professional.id);
    try {
      const payload = rows as Json;
      const { error: saveError } = await supabase.rpc("save_professional_working_hours", {
        p_tenant_id: tenant.id,
        p_professional_id: professional.id,
        p_hours: payload,
      });
      if (saveError) throw new Error(saveError.message);
      setWorkingHoursDrafts((existing) => ({
        ...existing,
        [professional.id]: rows,
      }));
      setSavedWorkingHours((existing) => ({
        ...existing,
        [professional.id]: rows,
      }));
      setNotice(`Horarios de ${professional.display_name} guardados.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudieron guardar los horarios.");
    } finally {
      setSavingHoursId(null);
    }
  }

  async function createBlockedTime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tenant) return;
    setError("");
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
      setError(caught instanceof Error ? caught.message : "No se pudo crear el bloqueo.");
    }
  }

  async function deleteBlockedTime(block: BlockedTime) {
    setError("");
    const { error: deleteError } = await supabase.from("blocked_times").delete().eq("id", block.id);
    if (deleteError) setError(deleteError.message);
    else if (session) await loadWorkspace(session.user.id);
  }

  const selectedHoursProfessional = professionals.find(
    (professional) => professional.id === selectedHoursProfessionalId,
  );
  const selectedHoursDraft = selectedHoursProfessional
    ? workingHoursDrafts[selectedHoursProfessional.id] ?? []
    : [];
  const selectedHoursAreDirty = selectedHoursProfessional !== undefined &&
    JSON.stringify(selectedHoursDraft) !==
      JSON.stringify(savedWorkingHours[selectedHoursProfessional.id] ?? []);

  if (loading) {
    return <main className="agenda-page"><div className="agenda-main">Cargando configuración…</div></main>;
  }

  if (!session) {
    return (
      <main className="agenda-page">
        <section className="manual-modal auth-panel">
          <header className="manual-modal-header"><div><span className="manual-modal-eyebrow">VENTIFAI</span><h1>Iniciar sesión</h1></div></header>
          {error && <p className="manual-form-error" role="alert">{error}</p>}
          <p className="auth-contact">Iniciá sesión desde el panel para administrar tu negocio.</p>
          <Link className="manual-save-button configuration-login-link" href="/admin">Ir a iniciar sesión</Link>
        </section>
      </main>
    );
  }

  if (!tenant) {
    return <main className="agenda-page"><div className="agenda-main">{error || "Redirigiendo al inicio…"}</div></main>;
  }

  if (!tenant.activo) {
    return (
      <main className="agenda-page">
        <section className="account-paused">
          <span className="manual-modal-eyebrow">VENTIFAI · {tenant.name}</span>
          <h1>Cuenta temporalmente pausada</h1>
          <p>La configuración no está disponible mientras la cuenta está pausada.</p>
          <button className="manual-save-button" type="button" onClick={() => void signOut()}>Cerrar sesión</button>
        </section>
      </main>
    );
  }

  if (role !== "owner" && role !== "admin") {
    return (
      <main className="agenda-page">
        <div className="agenda-main">
          <p className="agenda-storage-error" role="alert">No tenés permisos para administrar la configuración de este negocio.</p>
          <Link className="configuration-back-link" href="/admin">Volver a la Agenda</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="agenda-page">
      <header className="agenda-header">
        <div className="agenda-header-inner">
          <Link className="agenda-brand" href="/admin" aria-label="Ventifai, agenda">
            <span className="agenda-brand-mark"><i /><i /><i /></span><span>ventifai</span>
            <span className="agenda-brand-divider" /><span className="agenda-brand-section">Configuración</span>
          </Link>
          <div className="agenda-header-right">
            <span className="agenda-live"><i /> {tenant.name}</span>
            <AdminAccountMenu email={session.user.email ?? ""} onSignOut={() => void signOut()} />
          </div>
        </div>
      </header>

      <div className="agenda-main configuration-main">
        <section className="agenda-welcome configuration-welcome">
          <div>
            <div className="agenda-eyebrow"><span>{tenant.name.toLocaleUpperCase("es-AR")}</span><i /> PANEL DEL NEGOCIO</div>
            <h1>Configuración</h1>
            <p>Administrá los datos, horarios y recursos de tu negocio.</p>
          </div>
          <Link className="configuration-back-link" href="/admin">← Volver a la Agenda</Link>
        </section>

        {error && <div className="agenda-storage-error" role="alert">{error}<button type="button" onClick={() => setError("")}>×</button></div>}
        {notice && <div className="agenda-toast" role="status"><span>✓</span>{notice}<button type="button" aria-label="Cerrar aviso" onClick={() => setNotice("")}>×</button></div>}

        <section className="business-management configuration-management">
          <div className="configuration-section-heading"><h2>Negocio</h2><p>La información que ven tus clientes.</p></div>
          <div className="management-grid">
            <section className="management-card">
              <h3>Datos públicos</h3>
              <form className="tenant-settings" onSubmit={(event) => void updateTenant(event)}>
                <label>Nombre<input name="name" required maxLength={120} defaultValue={tenant.name} /></label>
                <label>Enlace público<input name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" defaultValue={tenant.slug} /></label>
                <button type="submit">Guardar negocio</button>
                <a href={`/${tenant.slug}`} target="_blank" rel="noreferrer">Ver página pública ↗</a>
              </form>
            </section>
            <TenantGalleryManager key={tenant.id} tenantId={tenant.id} />

            <section className="management-card">
              <h3>Servicios</h3>
              {services.map((service) => (
                <form className="management-row service-management-row" key={service.id} onSubmit={(event) => void saveService(event, service)}>
                  <input name="name" aria-label="Nombre del servicio" required defaultValue={service.name} />
                  <input name="duration" aria-label="Duración en minutos" type="number" min="5" required defaultValue={service.duration_minutes} />
                  <input name="price" aria-label="Precio" type="number" min="0" required defaultValue={service.price} />
                  <label className="service-deposit-control"><span>Seña</span><select name="deposit_type" aria-label="Tipo de seña" defaultValue={service.deposit_type}><option value="none">A coordinar</option><option value="fixed">Monto fijo</option><option value="percentage">Porcentaje</option></select></label>
                  <label className="service-deposit-control"><span>Monto / %</span><input name="deposit_value" aria-label="Monto o porcentaje de la seña" type="number" min="0" step="0.01" defaultValue={service.deposit_value} /></label>
                  <button type="submit">Guardar</button>
                  <button type="button" onClick={() => void toggleService(service)}>{service.is_active ? "Pausar" : "Activar"}</button>
                </form>
              ))}
              <form className="management-add" onSubmit={(event) => void addService(event)}>
                <input required aria-label="Nuevo servicio" placeholder="Servicio" value={serviceName} onChange={(event) => setServiceName(event.target.value)} />
                <input required type="number" min="5" aria-label="Duración" value={serviceDuration} onChange={(event) => setServiceDuration(event.target.value)} />
                <input required type="number" min="0" aria-label="Precio" placeholder="$" value={servicePrice} onChange={(event) => setServicePrice(event.target.value)} />
                <select aria-label="Tipo de seña del nuevo servicio" value={newDepositType} onChange={(event) => { const value = parseDepositType(event.target.value); if (value) { setNewDepositType(value); if (value === "none") setNewDepositValue("0"); } }}>
                  <option value="none">A coordinar</option>
                  <option value="fixed">Seña fija</option>
                  <option value="percentage">Seña %</option>
                </select>
                <input type="number" min="0" step="0.01" aria-label="Monto o porcentaje de seña" placeholder="Seña" value={newDepositValue} disabled={newDepositType === "none"} onChange={(event) => setNewDepositValue(event.target.value)} />
                <button type="submit">＋ Agregar</button>
              </form>
              <small className="service-deposit-help">Si el valor queda en cero o en “A coordinar”, no se crea un pago online.</small>
            </section>

            <section className="management-card">
              <h3>Profesionales</h3>
              {professionals.map((professional) => (
                <form className="management-row professional-management-row" key={professional.id} onSubmit={(event) => void saveProfessional(event, professional)}>
                  <input name="name" aria-label="Nombre del profesional" required defaultValue={professional.display_name} />
                  <label className="professional-slot-duration"><span>Duración (min)</span><input name="slot_duration_minutes" aria-label="Duración promedio del turno en minutos" type="number" min="10" max="180" step="1" required defaultValue={professional.slot_duration_minutes} /></label>
                  <span>{professional.is_active ? "Activo" : "Inactivo"}</span>
                  <button type="submit">Guardar</button>
                  <button type="button" onClick={() => void toggleProfessional(professional)}>{professional.is_active ? "Pausar" : "Activar"}</button>
                </form>
              ))}
              <small className="professional-duration-help">La grilla pública usa este intervalo.</small>
              <form className="management-add professional-add-form" onSubmit={(event) => void addProfessional(event)}>
                <input required aria-label="Nuevo profesional" name="name" placeholder="Nombre" value={newProfessionalName} onChange={(event) => setNewProfessionalName(event.target.value)} />
                <label className="professional-slot-duration"><span>Duración promedio del turno (minutos)</span><input name="slot_duration_minutes" aria-label="Duración promedio del turno en minutos" type="number" min="10" max="180" step="1" required value={newProfessionalSlotDuration} onChange={(event) => setNewProfessionalSlotDuration(event.target.value)} /></label>
                <button type="submit">＋ Agregar</button>
              </form>
            </section>
          </div>
        </section>

        <section className="business-management configuration-management">
          <div className="configuration-section-heading"><h2>Pagos</h2><p>Configurá dónde se acreditan las señas de tus reservas.</p></div>
          <div className="management-grid">
            <section className="management-card mercado-pago-card">
              <div className="mercado-pago-card-heading">
                <h3>Mercado Pago</h3>
                <span className={mercadoPagoStatus.connected ? "mercado-pago-status connected" : "mercado-pago-status"}>
                  {mercadoPagoLoading
                    ? "Consultando…"
                    : mercadoPagoStatus.connected
                      ? "Conectada"
                      : "Sin conectar"}
                </span>
              </div>
              {mercadoPagoStatus.connected ? (
                <p className="mercado-pago-description">
                  Cuenta {mercadoPagoStatus.mpUserId}
                  {mercadoPagoStatus.connectedAt
                    ? ` · conectada el ${new Date(mercadoPagoStatus.connectedAt).toLocaleDateString("es-AR")}`
                    : ""}
                </p>
              ) : (
                <p className="mercado-pago-description">
                  Las señas se acreditan directamente en la cuenta Mercado Pago del dueño.
                </p>
              )}
              {mercadoPagoError && <p className="configuration-hours-error" role="alert">{mercadoPagoError}</p>}
              {role === "owner" ? (
                <div className="mercado-pago-actions">
                  <a
                    className="mercado-pago-connect-button"
                    href={`/api/mp/connect?tenant_id=${encodeURIComponent(tenant.id)}`}
                  >
                    {mercadoPagoStatus.connected
                      ? "Reconectar cuenta"
                      : "Conectar con Mercado Pago"}
                  </a>
                  {mercadoPagoStatus.connected && (
                    <button
                      className="mercado-pago-disconnect-button"
                      type="button"
                      disabled={mercadoPagoBusy || mercadoPagoLoading}
                      onClick={() => void disconnectMercadoPago()}
                    >
                      {mercadoPagoBusy ? "Desconectando…" : "Desconectar"}
                    </button>
                  )}
                </div>
              ) : (
                <small className="service-deposit-help">
                  Solo el dueño del negocio puede conectar o desconectar la cuenta.
                </small>
              )}
            </section>
          </div>
        </section>

        <section className="business-management configuration-management">
          <div className="configuration-section-heading"><h2>Horarios de atención</h2><p>Configurá los días y rangos disponibles para cada profesional.</p></div>
          {hoursLoadingError && (
            <p className="configuration-hours-error" role="alert">
              No se pudieron cargar los horarios. Aplicá <code>supabase/professional-working-hours-admin.sql</code> en Supabase y volvé a cargar esta página. Detalle: {hoursLoadingError}
            </p>
          )}
          {professionals.length === 0 ? (
            <p className="configuration-empty">Agregá un profesional para configurar sus horarios.</p>
          ) : !hoursLoadingError && (
            <div className="working-hours-panel">
              <label className="working-hours-selector">
                <span>Profesional</span>
                <select
                  value={selectedHoursProfessionalId}
                  onChange={(event) => setSelectedHoursProfessionalId(event.target.value)}
                >
                  {professionals.map((professional) => (
                    <option key={professional.id} value={professional.id}>
                      {professional.display_name}{professional.is_active ? "" : " (pausado)"}
                    </option>
                  ))}
                </select>
              </label>
              {selectedHoursProfessional && (
                <div className="working-hours-grid">
                  <section className="management-card working-hours-card" key={selectedHoursProfessional.id}>
                    <header className="working-hours-heading">
                      <div>
                        <h3>{selectedHoursProfessional.display_name}</h3>
                        <div className="working-hours-professional-meta">
                          <span className={selectedHoursProfessional.is_active ? "active" : "paused"}>
                            {selectedHoursProfessional.is_active ? "Activo" : "Pausado"}
                          </span>
                          <small>{selectedHoursProfessional.slot_duration_minutes} min por turno</small>
                        </div>
                      </div>
                      <small>Horario local · {tenant.timezone}</small>
                    </header>
                    <div className="working-hours-week">
                      {WEEKDAYS.map((weekdayName, weekday) => {
                        const dayRanges = selectedHoursDraft
                          .map((range, index) => ({ ...range, index }))
                          .filter((range) => range.weekday === weekday)
                          .sort((left, right) => left.start_time.localeCompare(right.start_time));
                        return (
                          <fieldset className="working-hours-day" key={weekday}>
                            <legend><span>{weekdayName}</span><small>{dayRanges.length === 0 ? "Cerrado" : `${dayRanges.length} ${dayRanges.length === 1 ? "rango" : "rangos"}`}</small></legend>
                            {dayRanges.map((range) => (
                              <div className="working-hours-range" key={`${selectedHoursProfessional.id}-${weekday}-${range.index}`}>
                                <label><span>Desde</span><input type="time" required value={range.start_time} onChange={(event) => editWorkingHour(selectedHoursProfessional.id, range.index, "start_time", event.target.value)} /></label>
                                <label><span>Hasta</span><input type="time" required value={range.end_time} onChange={(event) => editWorkingHour(selectedHoursProfessional.id, range.index, "end_time", event.target.value)} /></label>
                                <button type="button" aria-label={`Quitar rango de ${weekdayName}`} onClick={() => removeWorkingRange(selectedHoursProfessional.id, range.index)}>Quitar</button>
                              </div>
                            ))}
                            <button className="working-hours-add" type="button" onClick={() => addWorkingRange(selectedHoursProfessional.id, weekday)}>＋ Agregar rango</button>
                          </fieldset>
                        );
                      })}
                    </div>
                    <div className="working-hours-actions">
                      {selectedHoursAreDirty && (
                        <button
                          className="working-hours-discard"
                          type="button"
                          disabled={savingHoursId !== null}
                          onClick={() => discardWorkingHours(selectedHoursProfessional)}
                        >
                          Descartar cambios
                        </button>
                      )}
                      <button
                        className="working-hours-save"
                        type="button"
                        disabled={savingHoursId !== null || !selectedHoursAreDirty}
                        onClick={() => void saveWorkingHours(selectedHoursProfessional)}
                      >
                        {savingHoursId === selectedHoursProfessional.id ? "Guardando…" : "Guardar horarios"}
                      </button>
                    </div>
                  </section>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="business-management configuration-management">
          <div className="configuration-section-heading"><h2>Bloqueos puntuales</h2><p>Feriados, ausencias o excepciones para fechas específicas.</p></div>
          <section className="management-card">
            <form className="management-add block-form" onSubmit={(event) => void createBlockedTime(event)}>
              <select aria-label="Profesional" value={blockProfessionalId} onChange={(event) => setBlockProfessionalId(event.target.value)}>
                <option value="">Todo el negocio</option>
                {professionals.filter((item) => item.is_active).map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
              </select>
              <input required type="date" aria-label="Fecha" value={blockDate} onChange={(event) => setBlockDate(event.target.value)} />
              <input required type="time" aria-label="Desde" value={blockStart} onChange={(event) => setBlockStart(event.target.value)} />
              <input required type="time" aria-label="Hasta" value={blockEnd} onChange={(event) => setBlockEnd(event.target.value)} />
              <input aria-label="Descripción" placeholder="Motivo (opcional)" value={blockDescription} onChange={(event) => setBlockDescription(event.target.value)} />
              <button type="submit">Agregar bloqueo</button>
            </form>
            {blockedTimes.map((block) => (
              <div className="management-row blocked-time-row" key={block.id}>
                <span>{new Date(block.starts_at).toLocaleDateString("es-AR", { timeZone: tenant.timezone })} · {timeLabel(block.starts_at, tenant.timezone)}–{timeLabel(block.ends_at, tenant.timezone)}{block.description ? ` · ${block.description}` : ""}</span>
                <button type="button" onClick={() => void deleteBlockedTime(block)}>Eliminar</button>
              </div>
            ))}
            {blockedTimes.length === 0 && <p className="configuration-empty">No hay bloqueos puntuales.</p>}
          </section>
        </section>

        <footer className="agenda-footer"><span>© Ventifai <i /> Tu negocio, siempre en orden.</span><span>{tenant.name} <i /> {tenant.slug}</span></footer>
      </div>
    </main>
  );
}
