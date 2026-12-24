CREATE OR REPLACE FUNCTION public.create_tenant_for_owner(
  p_name text,
  p_slug text,
  p_rubro text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_tenant_id uuid;
  current_user_id uuid := (SELECT auth.uid());
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF length(trim(p_name)) = 0 OR length(trim(p_name)) > 120 THEN
    RAISE EXCEPTION 'invalid business name' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.tenants (name, slug, rubro)
  VALUES (trim(p_name), lower(trim(p_slug)), p_rubro)
  RETURNING id INTO new_tenant_id;

  INSERT INTO public.tenant_memberships (tenant_id, user_id, role)
  VALUES (new_tenant_id, current_user_id, 'owner');

  RETURN new_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_tenant_for_owner(text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tenant_for_owner(text, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.create_public_booking(
  p_tenant_slug text,
  p_service_id uuid,
  p_professional_id uuid,
  p_customer_name text,
  p_customer_email text,
  p_cliente_whatsapp text,
  p_starts_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  selected_tenant_id uuid;
  service_duration integer;
  professional_slot_duration integer;
  local_start timestamp;
  valid_start boolean;
  new_appointment_id uuid;
BEGIN
  IF p_customer_name IS NULL OR length(trim(p_customer_name)) = 0
    OR length(trim(p_customer_name)) > 120
    OR p_cliente_whatsapp IS NULL OR length(trim(p_cliente_whatsapp)) = 0
    OR p_starts_at IS NULL THEN
    RAISE EXCEPTION 'invalid customer details' USING ERRCODE = '22023';
  END IF;
  IF p_starts_at <= clock_timestamp() + interval '30 minutes' THEN
    RAISE EXCEPTION 'booking requires 30 minutes advance notice'
      USING ERRCODE = '22023';
  END IF;
  IF p_customer_email IS NOT NULL
    AND p_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'invalid customer email' USING ERRCODE = '22023';
  END IF;

  SELECT tenant.id
  INTO selected_tenant_id
  FROM public.tenants AS tenant
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active';
  IF selected_tenant_id IS NULL THEN
    RAISE EXCEPTION 'business is not available' USING ERRCODE = 'P0002';
  END IF;

  SELECT service.duration_minutes
  INTO service_duration
  FROM public.services AS service
  WHERE service.id = p_service_id
    AND service.tenant_id = selected_tenant_id
    AND service.is_active;
  IF service_duration IS NULL THEN
    RAISE EXCEPTION 'service is not available' USING ERRCODE = 'P0002';
  END IF;

  SELECT professional.slot_duration_minutes
  INTO professional_slot_duration
  FROM public.professionals AS professional
  WHERE professional.id = p_professional_id
    AND professional.tenant_id = selected_tenant_id
    AND professional.is_active;
  IF professional_slot_duration IS NULL THEN
    RAISE EXCEPTION 'professional is not available' USING ERRCODE = 'P0002';
  END IF;

  SELECT p_starts_at AT TIME ZONE tenant.timezone
  INTO local_start
  FROM public.tenants AS tenant
  WHERE tenant.id = selected_tenant_id;
  SELECT EXISTS (
    SELECT 1
    FROM public.professional_working_hours AS hours
    WHERE hours.tenant_id = selected_tenant_id
      AND hours.professional_id = p_professional_id
      AND hours.weekday = EXTRACT(DOW FROM local_start)::smallint
      AND local_start >= local_start::date + hours.start_time
      AND local_start + make_interval(mins => service_duration)
        <= local_start::date + hours.end_time
      AND local_start = date_trunc('minute', local_start)
      AND mod(
        EXTRACT(EPOCH FROM (local_start - (local_start::date + hours.start_time)))::integer,
        professional_slot_duration * 60
      ) = 0
  )
  INTO valid_start;
  IF NOT valid_start THEN
    RAISE EXCEPTION 'invalid booking start time' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.blocked_times AS blocked
    WHERE blocked.tenant_id = selected_tenant_id
      AND (blocked.professional_id IS NULL OR blocked.professional_id = p_professional_id)
      AND tstzrange(blocked.starts_at, blocked.ends_at, '[)')
        && tstzrange(p_starts_at, p_starts_at + make_interval(mins => service_duration), '[)')
  ) THEN
    RAISE EXCEPTION 'booking overlaps a blocked time' USING ERRCODE = '23P01';
  END IF;

  INSERT INTO public.appointments (
    tenant_id,
    professional_id,
    service_id,
    customer_name,
    customer_email,
    cliente_whatsapp,
    origen,
    starts_at,
    ends_at,
    status
  )
  VALUES (
    selected_tenant_id,
    p_professional_id,
    p_service_id,
    trim(p_customer_name),
    NULLIF(trim(p_customer_email), ''),
    trim(p_cliente_whatsapp),
    'web',
    p_starts_at,
    p_starts_at + make_interval(mins => service_duration),
    'pendiente_pago'
  )
  RETURNING id INTO new_appointment_id;

  RETURN new_appointment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_public_booking(
  text, uuid, uuid, text, text, text, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_public_booking(
  text, uuid, uuid, text, text, text, timestamptz
) TO anon, authenticated;
