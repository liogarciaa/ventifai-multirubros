# Ventifai — Agenda y turnos online

Plataforma web de gestión de turnos para negocios de servicios. Ventifai conecta una agenda de administración con una página pública de reservas, para que cada negocio pueda organizar su operación y sus clientes encuentren un turno sin depender de mensajes o anotaciones dispersas.

> Proyecto full-stack desarrollado como solución multi-rubro y como parte de mi portfolio de Ingeniería en Sistemas.

## El problema

Muchos negocios pequeños coordinan sus turnos de forma manual, entre chats, llamadas y calendarios separados. Esto puede generar reservas superpuestas, horarios desactualizados, dificultad para administrar al equipo y poca visibilidad sobre los ingresos.

Ventifai centraliza esa operación: ofrece una página de reservas para clientes y un panel privado para administrar turnos, servicios, profesionales y disponibilidad desde un mismo lugar.

## Funcionalidades

- **Reservas públicas por negocio:** cada negocio tiene una URL propia (`/nombre-del-negocio`) para que sus clientes consulten servicios, profesionales y horarios.
- **Flujo de reserva guiado:** selección de servicio, profesional, fecha y horario; captura de nombre, WhatsApp y email opcional.
- **Agenda de administración:** vista diaria con estados, acciones para confirmar o cancelar turnos y acceso directo para contactar al cliente por WhatsApp.
- **Turnos manuales:** carga de reservas recibidas por otros canales.
- **Gestión del negocio:** edición de datos públicos, servicios y profesionales, configuración del intervalo de turnos por profesional, además de activarlos o pausarlos.
- **Grilla dinámica:** los horarios públicos se generan con el intervalo y la jornada del profesional; cada servicio conserva su duración de reserva.
- **Galería por negocio:** hasta cinco imágenes WebP optimizadas en el navegador, con administración privada y visualización pública responsive.
- **Bloqueo de disponibilidad:** permite bloquear horarios para todo el negocio o para un profesional específico.
- **Balance:** resumen por día, semana o mes, con desglose por servicio y profesional, señas registradas y saldos a cobrar en el local.
- **Actualización en tiempo real:** los cambios de turnos y bloqueos actualizan la disponibilidad pública.
- **Experiencia multi-rubro:** presets iniciales para barbería, manicuría, estética y peluquería.

## Aspectos técnicos destacados

- **Arquitectura multi-tenant:** los datos se asocian a un negocio (`tenant`) y sus miembros, servicios, profesionales, turnos y bloqueos.
- **Seguridad en la base de datos:** políticas de Row Level Security (RLS) y funciones RPC controlan el acceso a los datos y las operaciones públicas. La clave `service_role` no se usa en el cliente.
- **Prevención de reservas conflictivas:** la disponibilidad se calcula teniendo en cuenta duración del servicio, turnos activos, bloqueos y anticipación mínima. El servidor y la base de datos vuelven a validar antes de registrar una reserva.
- **Fechas y zonas horarias:** los turnos se almacenan como instantes (`timestamptz`) y se muestran usando la zona horaria configurada para cada negocio.
- **Reservas temporales:** una reserva web queda pendiente de pago durante 15 minutos; mientras no venza, ocupa el horario.
- **Sincronización eficiente:** Supabase Realtime transmite invalidaciones de disponibilidad sin incluir datos personales; la página también cuenta con una consulta periódica de respaldo.
- **Tipado de base de datos:** el cliente de Supabase usa tipos TypeScript generados para mantener consistencia entre consultas y esquema.

## Stack tecnológico

| Área | Tecnología |
| --- | --- |
| Aplicación web | Next.js 16, React 19 |
| Lenguaje | TypeScript |
| Estilos | Tailwind CSS y CSS |
| Backend y base de datos | Supabase, PostgreSQL |
| Autenticación | Supabase Auth |
| Tiempo real | Supabase Realtime |

## Estructura del proyecto

```text
src/
├── app/
│   ├── (public)/[slug]/       # Página y experiencia de reserva pública
│   ├── admin/                 # Agenda, balance y configuración del negocio
├── config/                    # Presets de rubros
├── features/                  # Lógica de dominio por funcionalidad
├── lib/                       # Disponibilidad, reglas y clientes Supabase
└── types/
supabase/                      # Esquema, RPC, políticas y Realtime
```

## Puesta en marcha

### Requisitos

- Node.js compatible con Next.js 16 y npm.
- Un proyecto de Supabase.

### 1. Instalar dependencias

```bash
npm install
```

### 2. Configurar variables de entorno

Crear `.env.local` en la raíz:

```env
NEXT_PUBLIC_SUPABASE_URL=https://TU-PROYECTO.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=TU_CLAVE_ANON
```

Usar únicamente la clave pública `anon`/publishable. **Nunca** agregar la clave `service_role` al frontend ni subir secretos al repositorio.

### 3. Preparar Supabase

En el SQL Editor del proyecto, ejecutar los scripts en este orden:

1. `supabase/schema.sql`
2. `supabase/public-booking.sql`
3. `supabase/security-updates.sql`
4. `supabase/professional-slot-duration.sql`
5. `supabase/fix-public-booking-rpc.sql`
6. `supabase/realtime-availability.sql`
7. `supabase/tenant-photos.sql`

En una base ya configurada, ejecutar `supabase/professional-slot-duration.sql` para agregar el intervalo y la jornada predeterminada sin modificar reservas existentes.

Para mantener el acceso por invitación, desactivar los registros públicos en Supabase Auth y crear usuarios desde el flujo de invitación de Supabase.

### 4. Iniciar el entorno local

```bash
npm run dev
```

Abrir [http://localhost:3000](http://localhost:3000). La ruta raíz redirige al panel de administración. Para acceder, iniciar sesión con un usuario invitado de Supabase; si todavía no tiene un negocio asociado, el sistema lo lleva a la configuración inicial.

También están disponibles:

```bash
npm run build
npm run start
```

## Alcance actual

- La jornada inicial se carga por profesional como **09:00–13:00 y 14:00–18:00** todos los días; todavía no hay una pantalla para personalizar esos días y rangos. Se exige reservar con al menos 30 minutos de anticipación.
- Las reservas web se guardan como pendientes de pago por 15 minutos. El esquema contempla pagos de Mercado Pago y el balance puede leer pagos aprobados, pero el checkout y el webhook de Mercado Pago todavía no están integrados.
- El onboarding presenta opciones de horarios y estilo visual; en esta versión, esos valores son parte de la experiencia de configuración y no se guardan como preferencias del negocio.

## Más proyectos

- [Gym Manager](https://github.com/liogarciaa/gym-manager)

---

Desarrollado por **Lionel García** · [GitHub](https://github.com/liogarciaa)
