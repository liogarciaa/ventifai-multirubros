-- Run after the existing schema and booking RPC scripts.
-- Legacy conflict-review appointments are released as cancelled; inspect any
-- related approved payments separately and issue refunds when appropriate.
BEGIN;

DO $$
DECLARE
  unsupported_statuses text;
  conflict_count integer;
  status_constraint record;
BEGIN
  SELECT string_agg(DISTINCT appointment.status, ', ')
  INTO unsupported_statuses
  FROM public.appointments AS appointment
  WHERE appointment.status NOT IN (
    'pending', 'confirmed', 'completed', 'cancelled',
    'pendiente_pago', 'confirmado', 'confirmada', 'completado',
    'cancelada', 'vencida', 'conflicto_revision'
  );

  IF unsupported_statuses IS NOT NULL THEN
    RAISE EXCEPTION 'Unsupported appointment statuses must be resolved first: %',
      unsupported_statuses;
  END IF;

  SELECT count(*)
  INTO conflict_count
  FROM public.appointments
  WHERE status = 'conflicto_revision';

  IF conflict_count > 0 THEN
    RAISE NOTICE '% conflict-review appointment(s) will become cancelled; review related payments and refunds separately.',
      conflict_count;
  END IF;

  FOR status_constraint IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.appointments'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.appointments DROP CONSTRAINT %I',
      status_constraint.conname
    );
  END LOOP;
END;
$$;

DROP TRIGGER IF EXISTS appointments_status_transition ON public.appointments;

CREATE OR REPLACE FUNCTION public.set_appointment_payment_expiry()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'pending' THEN
      NEW.expires_at := COALESCE(
        NEW.expires_at,
        clock_timestamp() + interval '15 minutes'
      );
    ELSE
      NEW.expires_at := NULL;
    END IF;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'pending' THEN
      NEW.expires_at := COALESCE(
        NEW.expires_at,
        clock_timestamp() + interval '15 minutes'
      );
    ELSE
      NEW.expires_at := NULL;
    END IF;
  ELSE
    NEW.expires_at := OLD.expires_at;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_appointment_overlap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  appointment_is_active boolean;
BEGIN
  appointment_is_active := COALESCE(
    NEW.status = 'confirmed'
    OR (
      NEW.status = 'pending'
      AND NEW.expires_at > clock_timestamp()
    ),
    false
  );

  IF NOT appointment_is_active THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(NEW.tenant_id::text || ':' || NEW.professional_id::text, 0)
  );

  IF EXISTS (
    SELECT 1
    FROM public.appointments AS existing
    WHERE existing.tenant_id = NEW.tenant_id
      AND existing.professional_id = NEW.professional_id
      AND existing.id IS DISTINCT FROM NEW.id
      AND (
        existing.status = 'confirmed'
        OR (
          existing.status = 'pending'
          AND existing.expires_at > clock_timestamp()
        )
      )
      AND tstzrange(existing.starts_at, existing.ends_at, '[)')
        && tstzrange(NEW.starts_at, NEW.ends_at, '[)')
  ) THEN
    RAISE EXCEPTION 'appointment overlaps an active appointment'
      USING ERRCODE = '23P01';
  END IF;

  RETURN NEW;
END;
$$;

WITH normalized_statuses AS (
  SELECT id,
         CASE status
           WHEN 'pendiente_pago' THEN 'pending'
           WHEN 'confirmado' THEN 'confirmed'
           WHEN 'confirmada' THEN 'confirmed'
           WHEN 'completado' THEN 'completed'
           WHEN 'cancelada' THEN 'cancelled'
           WHEN 'vencida' THEN 'cancelled'
           WHEN 'conflicto_revision' THEN 'cancelled'
           ELSE status
         END AS status
  FROM public.appointments
)
UPDATE public.appointments AS appointment
SET status = normalized.status
FROM normalized_statuses AS normalized
WHERE appointment.id = normalized.id
  AND appointment.status IS DISTINCT FROM normalized.status;

ALTER TABLE public.appointments
  ALTER COLUMN status SET DEFAULT 'pending',
  ADD CONSTRAINT appointments_status_check
    CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled'));

DROP INDEX IF EXISTS public.appointments_pending_expiry_idx;
CREATE INDEX appointments_pending_expiry_idx
  ON public.appointments (expires_at)
  WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.prevent_invalid_appointment_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'pending' AND NEW.status IN ('confirmed', 'cancelled'))
    OR (OLD.status = 'confirmed' AND NEW.status IN ('completed', 'cancelled'))
  ) THEN
    RAISE EXCEPTION 'invalid appointment status transition: % -> %',
      OLD.status, NEW.status
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER appointments_status_transition
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_invalid_appointment_status_transition();

CREATE OR REPLACE FUNCTION public.public_booking_appointments(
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
      appointment.status = 'confirmed'
      OR (
        appointment.status = 'pending'
        AND appointment.expires_at > clock_timestamp()
      )
    );
$$;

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
    'pending'
  )
  RETURNING id INTO new_appointment_id;

  RETURN new_appointment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.public_booking_appointments(
  text, timestamptz, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_booking_appointments(
  text, timestamptz, timestamptz
) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.create_public_booking(
  text, uuid, uuid, text, text, text, timestamptz
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_public_booking(
  text, uuid, uuid, text, text, text, timestamptz
) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.set_appointment_payment_expiry()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_appointment_overlap()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.prevent_invalid_appointment_status_transition()
  FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
