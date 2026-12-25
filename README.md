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
SUPABASE_SERVICE_ROLE_KEY=TU_CLAVE_SERVICE_ROLE
APP_URL=http://localhost:3000
MP_CLIENT_ID=TU_CLIENT_ID
MP_CLIENT_SECRET=TU_CLIENT_SECRET
MP_REDIRECT_URI=http://localhost:3000/api/mp/callback
MP_TOKEN_ENCRYPTION_KEY=CLAVE_BASE64_DE_32_BYTES
MP_OAUTH_STATE_SECRET=SECRETO_ALEATORIO
MP_WEBHOOK_SECRET=SECRETO_DE_FIRMA_DE_MERCADO_PAGO
```

La clave `service_role` y los secretos de Mercado Pago son solo para el servidor: no usar el prefijo `NEXT_PUBLIC_` ni subirlos al repositorio. `MP_TOKEN_ENCRYPTION_KEY` debe representar 32 bytes aleatorios codificados en Base64. `MP_OAUTH_STATE_SECRET` debe ser otro secreto independiente de al menos 32 bytes. Obtener `MP_WEBHOOK_SECRET` en la configuración de Webhooks de la aplicación de Mercado Pago.

`MP_ACCESS_TOKEN` ya no se usa en producción para cobrar señas. Para pruebas locales, el fallback opcional requiere `MP_ALLOW_PLATFORM_TEST_FALLBACK=true` y un access token copiado del entorno **Prueba** de Mercado Pago Developers (puede comenzar con `TEST-` o `APP_USR-`). Habilitarlo solo en desarrollo o tests, nunca en Netlify/producción. Las señas productivas requieren que el dueño conecte su cuenta OAuth.

### 3. Preparar Supabase

En el SQL Editor del proyecto, ejecutar los scripts en este orden:

1. `supabase/schema.sql`
2. `supabase/public-booking.sql`
3. `supabase/security-updates.sql`
4. `supabase/professional-slot-duration.sql`
5. `supabase/fix-public-booking-rpc.sql`
6. `supabase/realtime-availability.sql`
7. `supabase/tenant-photos.sql`
8. `supabase/professional-working-hours-admin.sql`
9. `supabase/appointment-statuses.sql`
10. `supabase/mercado-pago.sql`

En Mercado Pago, registrar `MP_REDIRECT_URI` como URL de retorno OAuth y configurar el webhook `APP_URL/api/webhooks/mercadopago` para eventos de órdenes (`orders`). El flujo OAuth usa PKCE con S256, por lo que puede dejarse habilitado en la configuración avanzada de la aplicación. En Netlify, configurar las mismas variables privadas para el contexto de producción, usar el dominio HTTPS de producción en `APP_URL` y dejar deshabilitado el fallback de prueba.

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
- Las reservas web se guardan como pendientes por 15 minutos. Cada servicio puede cobrar una seña fija o porcentual; con seña cero, queda a coordinar. Los pagos por Mercado Pago usan OAuth por negocio y el webhook confirma el turno solo después de consultar la orden real.
- El onboarding presenta opciones de horarios y estilo visual; en esta versión, esos valores son parte de la experiencia de configuración y no se guardan como preferencias del negocio.

## Más proyectos

- [Gym Manager](https://github.com/liogarciaa/gym-manager)

---

Desarrollado por **Lionel García** · [GitHub](https://github.com/liogarciaa)
