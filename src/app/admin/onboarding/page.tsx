"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { RUBROS, type RubroId } from "../../../config/rubros";
import { createClient } from "../../../lib/supabase/client";
import "./onboarding.css";

type Service = {
  id: number;
  name: string;
  duration: number;
  price: string;
  enabled: boolean;
};

type DaySchedule = {
  name: string;
  enabled: boolean;
  from: string;
  to: string;
};

const STEPS = [
  "Tu negocio",
  "Servicios",
  "Quién atiende",
  "Horarios",
  "Tu página",
  "Compartir",
];

const RUBRO_IDS = Object.keys(RUBROS) as RubroId[];
function isRubroId(value: string): value is RubroId {
  return RUBRO_IDS.some((id) => id === value);
}

const INITIAL_SCHEDULE: DaySchedule[] = [
  { name: "Lunes", enabled: true, from: "09:00", to: "18:00" },
  { name: "Martes", enabled: true, from: "09:00", to: "18:00" },
  { name: "Miércoles", enabled: true, from: "09:00", to: "18:00" },
  { name: "Jueves", enabled: true, from: "09:00", to: "18:00" },
  { name: "Viernes", enabled: true, from: "09:00", to: "18:00" },
  { name: "Sábado", enabled: true, from: "09:00", to: "13:00" },
  { name: "Domingo", enabled: false, from: "09:00", to: "13:00" },
];

const THEME_DETAILS: Record<RubroId, { accent: string; tint: string; emoji: string }> = {
  barberia: { accent: "#243752", tint: "#e9edf2", emoji: "✂" },
  manicuria: { accent: "#b86e85", tint: "#f6e9ec", emoji: "✿" },
  estetica: { accent: "#7b8d77", tint: "#edf1e9", emoji: "✦" },
  peluqueria: { accent: "#a77e56", tint: "#f2ece4", emoji: "✳" },
};

const SERVICE_PRICES: Record<RubroId, [string, string, string, string]> = {
  barberia: ["8.000", "10.000", "7.000", "14.000"],
  manicuria: ["7.000", "12.000", "16.000", "24.000"],
  estetica: ["18.000", "22.000", "15.000", "9.000"],
  peluqueria: ["12.000", "10.000", "35.000", "48.000"],
};

function Icon({
  name,
  size = 18,
}: {
  name: "sparkle" | "arrow" | "check" | "copy" | "external" | "clock" | "plus";
  size?: number;
}) {
  const shared = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
  };

  switch (name) {
    case "sparkle":
      return <svg {...shared}><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></svg>;
    case "arrow":
      return <svg {...shared}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></svg>;
    case "check":
      return <svg {...shared}><path d="m5 12 4 4L19 6" /></svg>;
    case "copy":
      return <svg {...shared}><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></svg>;
    case "external":
      return <svg {...shared}><path d="M14 4h6v6" /><path d="m20 4-9 9" /><path d="M18 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5" /></svg>;
    case "clock":
      return <svg {...shared}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>;
    case "plus":
      return <svg {...shared}><path d="M12 5v14M5 12h14" /></svg>;
  }
}

function slugify(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export default function OnboardingPage() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [onboardingError, setOnboardingError] = useState("");
  const [step, setStep] = useState(0);
  const [businessName, setBusinessName] = useState("Estudio Aurora");
  const [professionalName, setProfessionalName] = useState("");
  const [rubro, setRubro] = useState<RubroId>("manicuria");
  const [deposit, setDeposit] = useState(true);
  const [mpConnected, setMpConnected] = useState(false);
  const [services, setServices] = useState<Service[]>(() =>
    RUBROS.manicuria.services.map((service, index) => ({
      id: index + 1,
      name: service.name,
      duration: service.durationMinutes,
      price: SERVICE_PRICES.manicuria[index],
      enabled: index < 3,
    })),
  );
  const [nextServiceId, setNextServiceId] = useState(5);
  const [teamMode, setTeamMode] = useState<"solo" | "team">("solo");
  const [schedule, setSchedule] = useState(INITIAL_SCHEDULE);
  const [cover, setCover] = useState(0);
  const [copied, setCopied] = useState<"link" | "message" | null>(null);
  const [copyError, setCopyError] = useState(false);
  const [galleryPhotos, setGalleryPhotos] = useState(2);

  const preset = RUBROS[rubro];
  const theme = THEME_DETAILS[rubro];
  const slug = slugify(businessName) || "mi-negocio";
  const bookingUrl = `https://app.ventifai.com.ar/${slug}`;
  const enabledServices = services.filter((service) => service.enabled);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setOnboardingError(error.message);
        setWorkspaceLoading(false);
        return;
      }
      if (!data.session) {
        router.replace("/admin");
        return;
      }
      void supabase
        .from("tenant_memberships")
        .select("tenant_id")
        .eq("user_id", data.session.user.id)
        .limit(1)
        .then(({ data: memberships, error: membershipError }) => {
          if (!active) return;
          if (membershipError) {
            setOnboardingError(membershipError.message);
            setWorkspaceLoading(false);
          } else if (memberships && memberships.length > 0) {
            void supabase
              .from("tenants")
              .select("id")
              .eq("id", memberships[0].tenant_id)
              .maybeSingle()
              .then(({ data: tenant, error: tenantError }) => {
                if (!active) return;
                if (tenantError) {
                  setOnboardingError(tenantError.message);
                  setWorkspaceLoading(false);
                } else if (tenant) {
                  router.replace("/admin");
                } else {
                  setWorkspaceLoading(false);
                }
              });
          } else {
            setWorkspaceLoading(false);
          }
        });
    });
    return () => {
      active = false;
    };
  }, [router, supabase]);

  function changeRubro(value: RubroId) {
    setRubro(value);
    setServices(
      RUBROS[value].services.map((service, index) => ({
        id: index + 1,
        name: service.name,
        duration: service.durationMinutes,
        price: SERVICE_PRICES[value][index],
        enabled: index < 3,
      })),
    );
    setNextServiceId(5);
  }

  function updateService(id: number, patch: Partial<Service>) {
    setServices((current) =>
      current.map((service) => (service.id === id ? { ...service, ...patch } : service)),
    );
  }

  function updateDay(index: number, patch: Partial<DaySchedule>) {
    setSchedule((current) =>
      current.map((day, dayIndex) => (dayIndex === index ? { ...day, ...patch } : day)),
    );
  }

  function addService() {
    setServices((current) => [
      ...current,
      { id: nextServiceId, name: "", duration: 30, price: "", enabled: true },
    ]);
    setNextServiceId((id) => id + 1);
  }

  async function copyText(kind: "link" | "message") {
    const message = `¡Hola! Ya podés reservar tu turno en ${businessName}: ${bookingUrl}`;
    try {
      await navigator.clipboard.writeText(kind === "link" ? bookingUrl : message);
      setCopyError(false);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 2200);
    } catch {
      setCopyError(true);
    }
  }

  function goToStep(target: number) {
    setStep(Math.max(0, Math.min(STEPS.length - 1, target)));
  }

  async function completeOnboarding() {
    const name = businessName.trim();
    const professional = professionalName.trim();
    const slug = slugify(name);
    if (!name || !slug) {
      setOnboardingError("Ingresá el nombre del negocio.");
      setStep(0);
      return;
    }
    if (!professional) {
      setOnboardingError("Ingresá el nombre del profesional principal.");
      setStep(2);
      return;
    }
    const selectedServices = services.filter((service) => service.enabled && service.name.trim());
    if (selectedServices.length === 0) {
      setOnboardingError("Seleccioná al menos un servicio.");
      setStep(1);
      return;
    }
    setCreating(true);
    setOnboardingError("");
    const { data: tenantId, error: createError } = await supabase.rpc("create_tenant_for_owner", {
      p_name: name,
      p_slug: slug,
      p_rubro: rubro,
    });
    if (createError) {
      setOnboardingError(createError.message);
      setCreating(false);
      return;
    }
    const [serviceResult, professionalResult] = await Promise.all([
      supabase.from("services").insert(selectedServices.map((service, index) => ({
        tenant_id: tenantId,
        name: service.name.trim(),
        duration_minutes: service.duration,
        price: Number(service.price.replace(/\./g, "").replace(",", ".")) || 0,
        currency: "ARS",
        is_active: true,
        sort_order: index,
      }))),
      supabase.from("professionals").insert({
        tenant_id: tenantId,
        display_name: professional,
        sort_order: 0,
      }),
    ]);
    if (serviceResult.error || professionalResult.error) {
      setOnboardingError(serviceResult.error?.message ?? professionalResult.error?.message ?? "No se pudo completar la configuración.");
      setCreating(false);
      return;
    }
    window.open(`/${slug}`, "_blank", "noopener,noreferrer");
    router.replace("/admin");
  }

  if (workspaceLoading) {
    return <div className="onboarding-shell"><main className="onboarding-main">Cargando configuración…</main></div>;
  }

  return (
    <div className="onboarding-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><span /><span /><span /></span>
          <span>ventifai</span>
          <span className="brand-divider" />
          <span className="brand-caption">Panel del negocio</span>
        </div>
        <div className="topbar-right">
          <span className="save-state"><span className="save-dot" /> Guardado automáticamente</span>
          <button className="avatar" type="button" aria-label="Perfil de Sofía">S</button>
        </div>
      </header>

      <main className="onboarding-main">
        <div className="welcome-row">
          <div>
            <div className="eyebrow"><Icon name="sparkle" size={15} /> CONFIGURACIÓN INICIAL</div>
            <h1>Tu negocio, listo para recibir turnos.</h1>
            <p className="welcome-copy">Unos pocos pasos y ya podés empezar a compartir tu página.</p>
            {onboardingError && <p className="copy-error" role="alert">{onboardingError}</p>}
          </div>
          <div className="time-estimate"><span className="time-icon"><Icon name="clock" size={16} /></span> Menos de 5 minutos</div>
        </div>

        <nav className="stepper" aria-label="Pasos de configuración">
          {STEPS.map((label, index) => (
            <button
              className={`step-chip${step === index ? " active" : ""}${step > index ? " complete" : ""}`}
              key={label}
              type="button"
              onClick={() => goToStep(index)}
              aria-current={step === index ? "step" : undefined}
            >
              <span className="step-number">{step > index ? <Icon name="check" size={13} /> : `0${index + 1}`}</span>
              <span className="step-label">{label}</span>
            </button>
          ))}
        </nav>

        <div className={`workspace step-${step + 1}`}>
          <section className="form-panel">
            <div className="panel-heading">
              <div className="panel-step">PASO 0{step + 1} <span>DE 06</span></div>
              <h2>{step === 0 ? "Contanos sobre tu negocio" : step === 1 ? "¿Qué servicios ofrecés?" : step === 2 ? "¿Quién va a atender?" : step === 3 ? "Elegí tus horarios" : step === 4 ? "Dale tu estilo a la página" : "¡Ya casi está!"}</h2>
              <p>{step === 0 ? "Empecemos por lo básico. Podés cambiar estos datos cuando quieras." : step === 1 ? "Preparamos una lista para vos. Marcá lo que ofrecés y ajustá los detalles." : step === 2 ? "Así tus clientes saben quién los va a recibir." : step === 3 ? "Tus clientes podrán reservar dentro de estos horarios." : step === 4 ? "Así es como te van a ver tus clientes al reservar." : "Compartí tu página y empezá a recibir reservas online."}</p>
            </div>

            {step === 0 && (
              <div className="form-content">
                <label className="field-label" htmlFor="business-name">Nombre del negocio</label>
                <input id="business-name" className="text-input" value={businessName} onChange={(event) => setBusinessName(event.target.value)} placeholder="Ej. Estudio Aurora" />
                <div className="field-hint">El nombre que tus clientes van a reconocer.</div>

                <label className="field-label rubro-label" htmlFor="business-type">Rubro</label>
                <div className="select-wrap">
                  <select id="business-type" className="text-input select-input" value={rubro} onChange={(event) => {
                    if (isRubroId(event.target.value)) changeRubro(event.target.value);
                  }}>
                    {RUBRO_IDS.map((id) => <option key={id} value={id}>{RUBROS[id].label}</option>)}
                  </select>
                  <span className="select-chevron">⌄</span>
                </div>
                <div className="deposit-card">
                  <div className="deposit-copy">
                    <span className="deposit-icon">$</span>
                    <span><strong>Pedir seña</strong><small>Reducí las ausencias confirmando con un pago previo.</small></span>
                  </div>
                  <button className={`toggle${deposit ? " on" : ""}`} type="button" role="switch" aria-checked={deposit} aria-label="Pedir seña" onClick={() => setDeposit(!deposit)}><span /></button>
                </div>
                {deposit && (
                  <button className={`mp-button${mpConnected ? " connected" : ""}`} type="button" onClick={() => setMpConnected(!mpConnected)}>
                    <span className="mp-mark">MP</span>
                    <span>{mpConnected ? "Mercado Pago conectado" : "Conectar Mercado Pago"}</span>
                    {mpConnected && <Icon name="check" size={16} />}
                  </button>
                )}
              </div>
            )}

            {step === 1 && (
              <div className="form-content service-content">
                <div className="suggested-note"><span className="note-sparkle"><Icon name="sparkle" size={15} /></span><span><strong>Sugeridos para {preset.label.toLowerCase()}</strong><small>Podés editar nombres, duración y precio.</small></span></div>
                <div className="service-list">
                  {services.map((service) => (
                    <div className={`service-row${service.enabled ? "" : " disabled"}`} key={service.id}>
                      <button className={`service-check${service.enabled ? " checked" : ""}`} type="button" role="checkbox" aria-checked={service.enabled} aria-label={`Incluir ${service.name || "servicio"}`} onClick={() => updateService(service.id, { enabled: !service.enabled })}>{service.enabled && <Icon name="check" size={13} />}</button>
                      <input className="service-name" value={service.name} onChange={(event) => updateService(service.id, { name: event.target.value })} aria-label="Nombre del servicio" placeholder="Nombre del servicio" />
                      <label className="mini-field"><input type="number" min="5" step="5" value={service.duration} onChange={(event) => updateService(service.id, { duration: Number(event.target.value) })} aria-label="Duración en minutos" /><span>min</span></label>
                      <label className="price-field"><span>$</span><input value={service.price} onChange={(event) => updateService(service.id, { price: event.target.value })} aria-label="Precio en pesos" placeholder="0" /></label>
                    </div>
                  ))}
                </div>
                <button className="add-service" type="button" onClick={addService}><Icon name="plus" size={16} /> Agregar otro servicio</button>
                <div className="service-footer"><span><span className="tiny-check"><Icon name="check" size={11} /></span> Tus servicios aparecen en tu página de reservas</span><span>{enabledServices.length} seleccionados</span></div>
              </div>
            )}

            {step === 2 && (
              <div className="form-content">
                <label className="field-label" htmlFor="professional-name">Profesional principal</label>
                <input id="professional-name" className="text-input" value={professionalName} onChange={(event) => setProfessionalName(event.target.value)} placeholder="Ej. María López" />
                <div className="field-hint">Podés cambiarlo o agregar más profesionales desde el panel.</div>
                <div className="choice-grid">
                  <button className={`choice-card${teamMode === "solo" ? " selected" : ""}`} type="button" aria-pressed={teamMode === "solo"} onClick={() => setTeamMode("solo")}>
                    <span className="choice-radio">{teamMode === "solo" && <span />}</span>
                    <span className="choice-icon solo-icon">☺</span>
                    <strong>Atiendo solo/a</strong>
                    <small>Una agenda simple, todo en un solo lugar.</small>
                    <span className="choice-people">1 persona</span>
                  </button>
                  <button className={`choice-card${teamMode === "team" ? " selected" : ""}`} type="button" aria-pressed={teamMode === "team"} onClick={() => setTeamMode("team")}>
                    <span className="choice-radio">{teamMode === "team" && <span />}</span>
                    <span className="choice-icon team-icon">♧</span>
                    <strong>Somos varios</strong>
                    <small>Cada profesional puede gestionar sus turnos.</small>
                    <span className="choice-people">Equipo</span>
                  </button>
                </div>
                <div className="info-banner"><span className="info-i">i</span><span>{teamMode === "solo" ? "Más adelante podés invitar a otras personas si tu equipo crece." : "Podés agregar profesionales y asignarles servicios desde tu panel."}</span></div>
              </div>
            )}

            {step === 3 && (
              <div className="form-content schedule-content">
                <div className="schedule-header"><span>DÍA</span><span>DISPONIBILIDAD</span><span>DESDE</span><span>HASTA</span></div>
                {schedule.map((day, index) => (
                  <div className={`schedule-row${day.enabled ? "" : " off"}`} key={day.name}>
                    <label className="day-toggle"><input type="checkbox" checked={day.enabled} onChange={() => updateDay(index, { enabled: !day.enabled })} /><span className="check-square">{day.enabled && <Icon name="check" size={13} />}</span><span>{day.name}</span></label>
                    <span className={`availability-pill${day.enabled ? " available" : ""}`}>{day.enabled ? "Abierto" : "Cerrado"}</span>
                    <input className="time-input" type="time" disabled={!day.enabled} value={day.from} onChange={(event) => updateDay(index, { from: event.target.value })} aria-label={`${day.name}: desde`} />
                    <input className="time-input" type="time" disabled={!day.enabled} value={day.to} onChange={(event) => updateDay(index, { to: event.target.value })} aria-label={`${day.name}: hasta`} />
                  </div>
                ))}
                <div className="schedule-tip"><Icon name="clock" size={15} /><span>Podés agregar pausas y horarios especiales desde tu calendario.</span></div>
              </div>
            )}

            {step === 4 && (
              <div className="form-content page-content">
                <span className="field-label">Estilo de portada</span>
                <div className="cover-options">
                  {["Minimal", "Editorial", "Natural"].map((option, index) => (
                    <button className={`cover-option cover-${index}${cover === index ? " selected" : ""}`} key={option} type="button" onClick={() => setCover(index)} aria-pressed={cover === index}>
                      <span className="cover-art"><span className="cover-sun" /><span className="cover-lines"><i /><i /><i /></span>{index === 1 && <span className="cover-flower">✿</span>}</span>
                      <span>{option}</span>{cover === index && <span className="cover-selected"><Icon name="check" size={11} /></span>}
                    </button>
                  ))}
                </div>
                <div className="field-label gallery-label">Galería de fotos <span className="optional">Opcional</span></div>
                <div className="gallery-row">
                  <button className="gallery-add" type="button" disabled={galleryPhotos >= 4} onClick={() => setGalleryPhotos((count) => Math.min(4, count + 1))}><Icon name="plus" size={19} /><span>{galleryPhotos >= 4 ? "Galería completa" : "Agregar foto"}</span></button>
                  {Array.from({ length: galleryPhotos }, (_, index) => (
                    <div className={`gallery-sample${index > 0 ? " gallery-sample-two" : ""} sample-${rubro}`} key={index}><span>{index === 0 ? theme.emoji : "✦"}</span></div>
                  ))}
                </div>
                <div className="field-hint gallery-hint">Las fotos ayudan a que tus clientes conozcan tu trabajo.</div>
              </div>
            )}

            {step === 5 && (
              <div className="form-content share-content">
                <div className="success-mark"><Icon name="check" size={26} /></div>
                <h3>¡Tu página está lista para compartir!</h3>
                <p>Este es tu enlace. Copialo y envialo a tus clientes para que puedan reservar.</p>
                <div className="share-url"><span><span className="url-lock">●</span> app.ventifai.com.ar/<strong>{slug}</strong></span><button type="button" onClick={() => copyText("link")}>{copied === "link" ? <Icon name="check" size={16} /> : <Icon name="copy" size={16} />}{copied === "link" ? "Copiado" : "Copiar enlace"}</button></div>
                <button className="whatsapp-button" type="button" onClick={() => copyText("message")}>
                  {copied === "message" ? <Icon name="check" size={17} /> : <span className="whatsapp-icon">◉</span>}{copied === "message" ? "Mensaje copiado" : "Copiar mensaje para WhatsApp Business"}
                </button>
                <div className="share-footnote">Tu página es pública y está disponible desde cualquier dispositivo.</div>
                {copyError && <div className="copy-error" role="status">No pudimos copiarlo. Revisá los permisos del navegador e intentá de nuevo.</div>}
              </div>
            )}

            <div className="panel-actions">
              <button className="back-button" type="button" onClick={() => goToStep(step - 1)} disabled={step === 0}><span>←</span> Atrás</button>
              <div className="action-right">
                {step < 5 && <button className="skip-button" type="button" onClick={() => goToStep(step + 1)}>Lo hago después</button>}
                {step < 5 ? (
                  <button className="primary-button" type="button" onClick={() => goToStep(step + 1)}>Continuar <Icon name="arrow" size={16} /></button>
                ) : (
                  <button className="primary-button" type="button" disabled={creating} onClick={() => void completeOnboarding()}>{creating ? "Creando..." : "Crear mi negocio"} <Icon name="external" size={16} /></button>
                )}
              </div>
            </div>
          </section>

          <aside className="preview-column">
            <div className="preview-title"><span>VISTA PREVIA</span><span className="live-pill"><i /> EN VIVO</span></div>
            <div className="phone">
              <div className="phone-notch"><span /></div>
              <div className="phone-screen">
                <div className={`phone-cover cover-bg-${cover}`} style={{ backgroundColor: theme.tint }}>
                  <div className="phone-cover-orb" style={{ backgroundColor: `${theme.accent}20` }} />
                  <div className="phone-cover-spark" style={{ color: theme.accent }}>{theme.emoji}</div>
                  <div className="phone-cover-top"><span>✦</span><span>•••</span></div>
                </div>
                <div className="phone-business">
                  <div className="business-avatar" style={{ background: theme.accent }}>{businessName.trim().charAt(0).toUpperCase() || "N"}</div>
                  <div className="phone-rating"><span>★★★★★</span> <small>4.9</small></div>
                  <h3>{businessName || "Tu negocio"}</h3>
                  <p>{preset.label} <span>·</span> Buenos Aires</p>
                  <div className="phone-description">Un espacio pensado para vos. Reservá tu próximo momento.</div>
                  <div className="phone-divider" />
                  <div className="phone-section-title">Servicios</div>
                  <div className="phone-services">
                    {enabledServices.slice(0, 2).map((service) => (
                      <div className="phone-service" key={service.id}><span><strong>{service.name || "Nuevo servicio"}</strong><small>{service.duration} min</small></span><b>${service.price || "—"}</b></div>
                    ))}
                    {enabledServices.length === 0 && <div className="phone-empty">Tus servicios aparecerán acá</div>}
                  </div>
                  <button className="phone-book-button" style={{ background: theme.accent }} type="button">Reservar turno <Icon name="arrow" size={13} /></button>
                </div>
              </div>
            </div>
            <div className="preview-caption"><span className="device-icon">▯</span> Así se verá en el celular de tus clientes</div>
            <div className="preview-person"><span className="person-avatar">M</span><span><strong>María ya está reservando</strong><small>Tu página se actualiza en tiempo real</small></span><span className="online-dot" /></div>
          </aside>
        </div>
        <footer className="onboarding-footer"><span>¿Necesitás ayuda? <a href="mailto:hola@ventifai.com.ar">Estamos para ayudarte</a></span><span>© Ventifai <i /> Hecho para negocios como el tuyo</span></footer>
      </main>
    </div>
  );
}
