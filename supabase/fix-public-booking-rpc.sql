DROP FUNCTION IF EXISTS public.public_booking_tenants(text);
DROP FUNCTION IF EXISTS public.public_booking_services(text);
DROP FUNCTION IF EXISTS public.public_booking_professionals(text);
DROP FUNCTION IF EXISTS public.public_booking_appointments(text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.public_booking_blocked_times(text, timestamptz, timestamptz);

CREATE FUNCTION public.public_booking_tenants(p_tenant_slug text)
RETURNS TABLE (
  slug text,
  name text,
  rubro text,
  timezone text,
  activo boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT tenant.slug, tenant.name, tenant.rubro, tenant.timezone, tenant.activo
  FROM public.tenants AS tenant
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active';
$$;

CREATE FUNCTION public.public_booking_services(p_tenant_slug text)
RETURNS TABLE (
  service_id uuid,
  name text,
  duration_minutes integer,
  price numeric,
  currency text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT service.id,
         service.name,
         service.duration_minutes,
         service.price,
         service.currency
  FROM public.services AS service
  JOIN public.tenants AS tenant ON tenant.id = service.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND service.is_active
  ORDER BY service.name;
$$;

CREATE FUNCTION public.public_booking_professionals(p_tenant_slug text)
RETURNS TABLE (
  professional_id uuid,
  display_name text,
  public_bio text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT professional.id,
         professional.display_name,
         professional.public_bio
  FROM public.professionals AS professional
  JOIN public.tenants AS tenant ON tenant.id = professional.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND professional.is_active
  ORDER BY professional.display_name;
$$;

CREATE FUNCTION public.public_booking_appointments(
  p_tenant_slug text,
  p_range_start timestamptz,
  p_range_end timestamptz
)
RETURNS TABLE (
  professional_id uuid,
  starts_at timestamptz,
  ends_at timestamptz,
  status text,
  expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT appointment.professional_id,
         appointment.starts_at,
         appointment.ends_at,
         appointment.status,
         appointment.expires_at
  FROM public.appointments AS appointment
  JOIN public.tenants AS tenant ON tenant.id = appointment.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND appointment.starts_at < p_range_end
    AND appointment.ends_at > p_range_start
    AND (
      appointment.status IN ('confirmado', 'confirmada')
      OR (
        appointment.status = 'pendiente_pago'
        AND appointment.expires_at > clock_timestamp()
      )
    );
$$;

CREATE FUNCTION public.public_booking_blocked_times(
  p_tenant_slug text,
  p_range_start timestamptz,
  p_range_end timestamptz
)
RETURNS TABLE (
  professional_id uuid,
  starts_at timestamptz,
  ends_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT blocked_time.professional_id,
         blocked_time.starts_at,
         blocked_time.ends_at
  FROM public.blocked_times AS blocked_time
  JOIN public.tenants AS tenant ON tenant.id = blocked_time.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND blocked_time.starts_at < p_range_end
    AND blocked_time.ends_at > p_range_start;
$$;

REVOKE ALL ON FUNCTION public.public_booking_tenants(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.public_booking_services(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.public_booking_professionals(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.public_booking_appointments(text, timestamptz, timestamptz)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION public.public_booking_blocked_times(text, timestamptz, timestamptz)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.public_booking_tenants(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_booking_services(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_booking_professionals(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_booking_appointments(text, timestamptz, timestamptz)
  TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_booking_blocked_times(text, timestamptz, timestamptz)
  TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

DROP VIEW IF EXISTS public.public_booking_tenants;
DROP VIEW IF EXISTS public.public_booking_services;
DROP VIEW IF EXISTS public.public_booking_professionals;
DROP VIEW IF EXISTS public.public_booking_appointments;
DROP VIEW IF EXISTS public.public_booking_blocked_times;
