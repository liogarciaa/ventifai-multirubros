ALTER TABLE public.professionals
  ADD COLUMN IF NOT EXISTS slot_duration_minutes integer NOT NULL DEFAULT 30;

UPDATE public.professionals
SET slot_duration_minutes = 30
WHERE slot_duration_minutes IS NULL;

ALTER TABLE public.professionals
  ALTER COLUMN slot_duration_minutes SET DEFAULT 30,
  ALTER COLUMN slot_duration_minutes SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.professionals'::regclass
      AND conname = 'professionals_slot_duration_minutes_check'
  ) THEN
    ALTER TABLE public.professionals
      ADD CONSTRAINT professionals_slot_duration_minutes_check
      CHECK (slot_duration_minutes BETWEEN 10 AND 180);
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.professional_working_hours (
  tenant_id uuid NOT NULL,
  professional_id uuid NOT NULL,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL CHECK (end_time > start_time),
  PRIMARY KEY (tenant_id, professional_id, weekday, start_time),
  FOREIGN KEY (tenant_id, professional_id)
    REFERENCES public.professionals (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE public.professional_working_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.professional_working_hours FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.professional_working_hours
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.seed_professional_working_hours()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  day_of_week integer;
BEGIN
  FOR day_of_week IN 0..6 LOOP
    INSERT INTO public.professional_working_hours (
      tenant_id, professional_id, weekday, start_time, end_time
    )
    VALUES
      (NEW.tenant_id, NEW.id, day_of_week, TIME '09:00', TIME '13:00'),
      (NEW.tenant_id, NEW.id, day_of_week, TIME '14:00', TIME '18:00')
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_professional_working_hours()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS professionals_seed_working_hours ON public.professionals;
CREATE TRIGGER professionals_seed_working_hours
  AFTER INSERT ON public.professionals
  FOR EACH ROW
  EXECUTE FUNCTION public.seed_professional_working_hours();

DROP TRIGGER IF EXISTS professional_working_hours_tenant_id_immutable
  ON public.professional_working_hours;
CREATE TRIGGER professional_working_hours_tenant_id_immutable
  BEFORE UPDATE ON public.professional_working_hours
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

INSERT INTO public.professional_working_hours (
  tenant_id, professional_id, weekday, start_time, end_time
)
SELECT professional.tenant_id, professional.id, day.weekday, hours.start_time, hours.end_time
FROM public.professionals AS professional
CROSS JOIN generate_series(0, 6) AS day(weekday)
CROSS JOIN (VALUES
  (TIME '09:00', TIME '13:00'),
  (TIME '14:00', TIME '18:00')
) AS hours(start_time, end_time)
ON CONFLICT DO NOTHING;

DROP FUNCTION IF EXISTS public.public_booking_professionals(text);
CREATE FUNCTION public.public_booking_professionals(p_tenant_slug text)
RETURNS TABLE (
  professional_id uuid,
  display_name text,
  public_bio text,
  slot_duration_minutes integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT professional.id,
         professional.display_name,
         professional.public_bio,
         professional.slot_duration_minutes
  FROM public.professionals AS professional
  JOIN public.tenants AS tenant ON tenant.id = professional.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND professional.is_active
  ORDER BY professional.display_name;
$$;

REVOKE ALL ON FUNCTION public.public_booking_professionals(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_booking_professionals(text)
  TO anon, authenticated;

DROP FUNCTION IF EXISTS public.public_booking_professional_hours(text);
CREATE FUNCTION public.public_booking_professional_hours(p_tenant_slug text)
RETURNS TABLE (
  professional_id uuid,
  weekday smallint,
  desde text,
  hasta text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT hours.professional_id,
         hours.weekday,
         to_char(hours.start_time, 'HH24:MI'),
         to_char(hours.end_time, 'HH24:MI')
  FROM public.professional_working_hours AS hours
  JOIN public.professionals AS professional
    ON professional.tenant_id = hours.tenant_id
    AND professional.id = hours.professional_id
  JOIN public.tenants AS tenant ON tenant.id = hours.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND professional.is_active
  ORDER BY hours.professional_id, hours.weekday, hours.start_time;
$$;

REVOKE ALL ON FUNCTION public.public_booking_professional_hours(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_booking_professional_hours(text)
  TO anon, authenticated;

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

NOTIFY pgrst, 'reload schema';
