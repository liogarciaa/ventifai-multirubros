-- Run after the existing schema and public booking RPC scripts.
BEGIN;

ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS deposit_type text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS deposit_value numeric(12, 2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.services'::regclass
      AND conname = 'services_deposit_type_check'
  ) THEN
    ALTER TABLE public.services
      ADD CONSTRAINT services_deposit_type_check
      CHECK (deposit_type IN ('none', 'fixed', 'percentage'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.services'::regclass
      AND conname = 'services_deposit_value_check'
  ) THEN
    ALTER TABLE public.services
      ADD CONSTRAINT services_deposit_value_check
      CHECK (
        deposit_value >= 0
        AND (deposit_type <> 'percentage' OR deposit_value <= 100)
        AND (deposit_type <> 'fixed' OR deposit_value <= price)
        AND (deposit_type <> 'none' OR deposit_value = 0)
      );
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.public_booking_services(text);
CREATE FUNCTION public.public_booking_services(p_tenant_slug text)
RETURNS TABLE (
  service_id uuid,
  name text,
  duration_minutes integer,
  price numeric,
  currency text,
  deposit_type text,
  deposit_value numeric
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT service.id,
         service.name,
         service.duration_minutes,
         service.price,
         service.currency,
         service.deposit_type,
         service.deposit_value
  FROM public.services AS service
  JOIN public.tenants AS tenant ON tenant.id = service.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
    AND service.is_active
  ORDER BY service.name;
$$;

REVOKE ALL ON FUNCTION public.public_booking_services(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_booking_services(text)
  TO anon, authenticated;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS mp_order_id text,
  ADD COLUMN IF NOT EXISTS idempotency_key uuid;

COMMENT ON COLUMN public.payments.provider_payment_id IS
  'Mercado Pago payment ID returned in the order transactions.';

CREATE UNIQUE INDEX IF NOT EXISTS payments_mp_order_id_unique
  ON public.payments (provider, mp_order_id)
  WHERE mp_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_unique
  ON public.payments (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.mercado_pago_connections (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants (id) ON DELETE CASCADE,
  mp_user_id text NOT NULL,
  access_token_encrypted text NOT NULL,
  refresh_token_encrypted text NOT NULL,
  mp_token_expires_at timestamptz NOT NULL,
  connected_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mercado_pago_oauth_states (
  state_hash text PRIMARY KEY CHECK (state_hash ~ '^[a-f0-9]{64}$'),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mercado_pago_oauth_states_expiry_idx
  ON public.mercado_pago_oauth_states (expires_at);

CREATE TABLE IF NOT EXISTS public.mercado_pago_webhook_events (
  event_key text PRIMARY KEY,
  mp_order_id text NOT NULL,
  topic text NOT NULL,
  action text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processed', 'needs_review')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);

CREATE INDEX IF NOT EXISTS mercado_pago_webhook_events_pending_idx
  ON public.mercado_pago_webhook_events (received_at)
  WHERE status = 'pending';

ALTER TABLE public.mercado_pago_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mercado_pago_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mercado_pago_oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mercado_pago_oauth_states FORCE ROW LEVEL SECURITY;
ALTER TABLE public.mercado_pago_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mercado_pago_webhook_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.mercado_pago_connections,
  public.mercado_pago_oauth_states,
  public.mercado_pago_webhook_events
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.mercado_pago_connections,
  public.mercado_pago_oauth_states,
  public.mercado_pago_webhook_events
TO service_role;

GRANT SELECT, INSERT, UPDATE ON public.payments TO service_role;
GRANT SELECT, UPDATE ON public.appointments TO service_role;
GRANT SELECT ON public.tenants TO service_role;

CREATE OR REPLACE FUNCTION public.apply_mercado_pago_order_update(
  p_tenant_id uuid,
  p_appointment_id uuid,
  p_mp_order_id text,
  p_provider_payment_id text,
  p_payment_status text,
  p_total_paid_amount numeric,
  p_currency text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  payment_row public.payments%ROWTYPE;
  appointment_status text;
  appointment_expires_at timestamptz;
BEGIN
  IF p_payment_status NOT IN (
    'pending', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back'
  ) THEN
    RAISE EXCEPTION 'invalid Mercado Pago payment status'
      USING ERRCODE = '22023';
  END IF;

  SELECT payment.*
  INTO payment_row
  FROM public.payments AS payment
  WHERE payment.tenant_id = p_tenant_id
    AND payment.appointment_id = p_appointment_id
    AND payment.mp_order_id = p_mp_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mercado Pago order is not linked to this appointment'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_payment_status = 'approved'
    AND (
      p_total_paid_amount IS DISTINCT FROM payment_row.amount
      OR p_currency IS DISTINCT FROM payment_row.currency
      OR p_provider_payment_id IS NULL
    ) THEN
    RAISE EXCEPTION 'approved Mercado Pago order amount or currency mismatch'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.payments
  SET provider_payment_id = COALESCE(
        p_provider_payment_id,
        provider_payment_id
      ),
      status = p_payment_status
  WHERE id = payment_row.id;

  IF p_payment_status <> 'approved' THEN
    RETURN false;
  END IF;

  SELECT appointment.status, appointment.expires_at
  INTO appointment_status, appointment_expires_at
  FROM public.appointments AS appointment
  WHERE appointment.tenant_id = p_tenant_id
    AND appointment.id = p_appointment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'appointment for Mercado Pago order was not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF appointment_status = 'confirmed' THEN
    RETURN true;
  END IF;

  IF appointment_status <> 'pending' THEN
    RETURN false;
  END IF;

  IF appointment_expires_at IS NULL
    OR appointment_expires_at <= clock_timestamp() THEN
    RETURN false;
  END IF;

  BEGIN
    UPDATE public.appointments
    SET status = 'confirmed'
    WHERE tenant_id = p_tenant_id
      AND id = p_appointment_id
      AND status = 'pending';
  EXCEPTION
    WHEN exclusion_violation THEN
      RETURN false;
  END;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_mercado_pago_order_update(
  uuid, uuid, text, text, text, numeric, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_mercado_pago_order_update(
  uuid, uuid, text, text, text, numeric, text
) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
