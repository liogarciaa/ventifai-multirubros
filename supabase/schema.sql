CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE
    CHECK (slug = lower(slug) AND slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  rubro text NOT NULL
    CHECK (rubro IN ('barberia', 'manicuria', 'estetica', 'peluqueria')),
  timezone text NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.tenant_memberships (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'professional')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX tenant_memberships_user_idx
  ON public.tenant_memberships (user_id, tenant_id);

CREATE TABLE public.professionals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (length(trim(display_name)) > 0),
  slot_duration_minutes integer NOT NULL DEFAULT 30
    CHECK (slot_duration_minutes BETWEEN 10 AND 180),
  public_bio text,
  avatar_url text,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX professionals_tenant_active_idx
  ON public.professionals (tenant_id, sort_order)
  WHERE is_active;

CREATE TABLE public.professional_working_hours (
  tenant_id uuid NOT NULL,
  professional_id uuid NOT NULL,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL CHECK (end_time > start_time),
  PRIMARY KEY (tenant_id, professional_id, weekday, start_time),
  FOREIGN KEY (tenant_id, professional_id)
    REFERENCES public.professionals (tenant_id, id) ON DELETE CASCADE
);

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
      (NEW.tenant_id, NEW.id, day_of_week, TIME '14:00', TIME '18:00');
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER professionals_seed_working_hours
  AFTER INSERT ON public.professionals
  FOR EACH ROW
  EXECUTE FUNCTION public.seed_professional_working_hours();

REVOKE ALL ON FUNCTION public.seed_professional_working_hours()
  FROM PUBLIC, anon, authenticated;

CREATE TABLE public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(trim(name)) > 0),
  description text,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  price numeric(12, 2) NOT NULL CHECK (price >= 0),
  currency text NOT NULL DEFAULT 'ARS' CHECK (currency ~ '^[A-Z]{3}$'),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX services_tenant_active_idx
  ON public.services (tenant_id, sort_order)
  WHERE is_active;

CREATE TABLE public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  professional_id uuid NOT NULL,
  service_id uuid NOT NULL,
  customer_user_id uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  customer_name text NOT NULL CHECK (length(trim(customer_name)) > 0),
  customer_email text,
  cliente_whatsapp text,
  origen text NOT NULL DEFAULT 'web'
    CHECK (origen IN ('web', 'manual')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  CHECK (
    origen = 'manual'
    OR (cliente_whatsapp IS NOT NULL AND length(trim(cliente_whatsapp)) > 0)
  ),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'completed', 'cancelled')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, professional_id)
    REFERENCES public.professionals (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id)
    REFERENCES public.services (tenant_id, id)
);

CREATE INDEX appointments_tenant_starts_idx
  ON public.appointments (tenant_id, starts_at);

CREATE INDEX appointments_professional_starts_idx
  ON public.appointments (tenant_id, professional_id, starts_at);

CREATE INDEX appointments_pending_expiry_idx
  ON public.appointments (expires_at)
  WHERE status = 'pending';

CREATE TABLE public.blocked_times (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  professional_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  kind text NOT NULL
    CHECK (kind IN ('feriado', 'vacaciones', 'bloqueo_manual')),
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, professional_id)
    REFERENCES public.professionals (tenant_id, id)
);

CREATE INDEX blocked_times_tenant_range_idx
  ON public.blocked_times (tenant_id, starts_at, ends_at);

CREATE INDEX blocked_times_professional_range_idx
  ON public.blocked_times (tenant_id, professional_id, starts_at, ends_at)
  WHERE professional_id IS NOT NULL;

CREATE TABLE public.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider = 'mercado_pago'),
  provider_payment_id text,
  preference_id text,
  external_reference text NOT NULL,
  status text NOT NULL
    CHECK (status IN ('created', 'pending', 'approved', 'rejected', 'cancelled', 'refunded', 'charged_back')),
  amount numeric(12, 2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'ARS' CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, appointment_id)
    REFERENCES public.appointments (tenant_id, id) ON DELETE CASCADE,
  UNIQUE (tenant_id, external_reference),
  UNIQUE (provider, provider_payment_id)
);

CREATE INDEX payments_tenant_appointment_idx
  ON public.payments (tenant_id, appointment_id, created_at DESC);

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

CREATE TRIGGER appointments_set_payment_expiry
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.set_appointment_payment_expiry();

REVOKE ALL ON FUNCTION public.set_appointment_payment_expiry()
  FROM PUBLIC, anon, authenticated;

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

CREATE TRIGGER zz_appointments_prevent_overlap
  BEFORE INSERT OR UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_appointment_overlap();

REVOKE ALL ON FUNCTION public.prevent_appointment_overlap()
  FROM PUBLIC, anon, authenticated;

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

REVOKE ALL ON FUNCTION public.prevent_invalid_appointment_status_transition()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.prevent_tenant_id_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    RAISE EXCEPTION 'tenant_id is immutable'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_memberships_tenant_id_immutable
  BEFORE UPDATE ON public.tenant_memberships
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER professionals_tenant_id_immutable
  BEFORE UPDATE ON public.professionals
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER professional_working_hours_tenant_id_immutable
  BEFORE UPDATE ON public.professional_working_hours
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER services_tenant_id_immutable
  BEFORE UPDATE ON public.services
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER appointments_tenant_id_immutable
  BEFORE UPDATE ON public.appointments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER blocked_times_tenant_id_immutable
  BEFORE UPDATE ON public.blocked_times
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

CREATE TRIGGER payments_tenant_id_immutable
  BEFORE UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_tenant_id_change();

REVOKE ALL ON FUNCTION public.prevent_tenant_id_change()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.is_tenant_member(
  p_tenant_id uuid,
  p_roles text[] DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_memberships AS membership
    WHERE membership.tenant_id = p_tenant_id
      AND membership.user_id = (SELECT auth.uid())
      AND (p_roles IS NULL OR membership.role = ANY (p_roles))
  );
$$;

REVOKE ALL ON FUNCTION public.is_tenant_member(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_tenant_member(uuid, text[]) TO authenticated;

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE public.professionals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.professionals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.professional_working_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.professional_working_hours FORCE ROW LEVEL SECURITY;
ALTER TABLE public.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.services FORCE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments FORCE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_times ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blocked_times FORCE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments FORCE ROW LEVEL SECURITY;

CREATE POLICY tenants_select_member ON public.tenants
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(id));

CREATE POLICY tenants_update_manager ON public.tenants
  FOR UPDATE TO authenticated
  USING (public.is_tenant_member(id, ARRAY['owner', 'admin']))
  WITH CHECK (public.is_tenant_member(id, ARRAY['owner', 'admin']));

CREATE POLICY memberships_select_self_or_manager ON public.tenant_memberships
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.is_tenant_member(tenant_id, ARRAY['owner', 'admin'])
  );

CREATE POLICY memberships_insert_manager ON public.tenant_memberships
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_tenant_member(tenant_id, ARRAY['owner'])
    OR (
      role = 'professional'
      AND public.is_tenant_member(tenant_id, ARRAY['admin'])
    )
  );

CREATE POLICY memberships_update_manager ON public.tenant_memberships
  FOR UPDATE TO authenticated
  USING (
    public.is_tenant_member(tenant_id, ARRAY['owner'])
    OR (
      role = 'professional'
      AND public.is_tenant_member(tenant_id, ARRAY['admin'])
    )
  )
  WITH CHECK (
    public.is_tenant_member(tenant_id, ARRAY['owner'])
    OR (
      role = 'professional'
      AND public.is_tenant_member(tenant_id, ARRAY['admin'])
    )
  );

CREATE POLICY memberships_delete_manager ON public.tenant_memberships
  FOR DELETE TO authenticated
  USING (
    public.is_tenant_member(tenant_id, ARRAY['owner'])
    OR (
      role = 'professional'
      AND public.is_tenant_member(tenant_id, ARRAY['admin'])
    )
  );

CREATE POLICY professionals_select_member ON public.professionals
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

CREATE POLICY professionals_insert_manager ON public.professionals
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY professionals_update_manager ON public.professionals
  FOR UPDATE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY professionals_delete_manager ON public.professionals
  FOR DELETE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY services_select_member ON public.services
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

CREATE POLICY services_insert_manager ON public.services
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY services_update_manager ON public.services
  FOR UPDATE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY services_delete_manager ON public.services
  FOR DELETE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY appointments_select_member ON public.appointments
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

CREATE POLICY appointments_insert_member ON public.appointments
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id));

CREATE POLICY appointments_update_member ON public.appointments
  FOR UPDATE TO authenticated
  USING (public.is_tenant_member(tenant_id))
  WITH CHECK (public.is_tenant_member(tenant_id));

CREATE POLICY appointments_delete_manager ON public.appointments
  FOR DELETE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY blocked_times_select_member ON public.blocked_times
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

CREATE POLICY blocked_times_insert_manager ON public.blocked_times
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY blocked_times_update_manager ON public.blocked_times
  FOR UPDATE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']))
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY blocked_times_delete_manager ON public.blocked_times
  FOR DELETE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

CREATE POLICY payments_select_member ON public.payments
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

REVOKE ALL ON TABLE
  public.tenants,
  public.tenant_memberships,
  public.professionals,
  public.professional_working_hours,
  public.services,
  public.appointments,
  public.blocked_times,
  public.payments
FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE ON public.tenants TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_memberships TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.professionals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.services TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.appointments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blocked_times TO authenticated;
GRANT SELECT ON public.payments TO authenticated;

