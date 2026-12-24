CREATE TABLE IF NOT EXISTS public.tenant_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE CASCADE,
  object_path text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_photos_object_path_check CHECK (
    object_path ~ (
      '^' || tenant_id::text ||
      '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.webp$'
    )
  )
);

CREATE INDEX IF NOT EXISTS tenant_photos_tenant_created_idx
  ON public.tenant_photos (tenant_id, created_at, id);

CREATE OR REPLACE FUNCTION public.enforce_tenant_photo_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  target_tenant_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    target_tenant_id := OLD.tenant_id;
  ELSE
    target_tenant_id := NEW.tenant_id;
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(target_tenant_id::text || ':tenant-photos', 0)
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF (
    SELECT count(*)
    FROM public.tenant_photos AS photo
    WHERE photo.tenant_id = target_tenant_id
  ) >= 5 THEN
    RAISE EXCEPTION 'Un negocio no puede tener más de 5 fotos'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tenant_photos_enforce_limit ON public.tenant_photos;
CREATE TRIGGER tenant_photos_enforce_limit
  BEFORE INSERT OR DELETE ON public.tenant_photos
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_tenant_photo_limit();

REVOKE ALL ON FUNCTION public.enforce_tenant_photo_limit()
  FROM PUBLIC, anon, authenticated;

ALTER TABLE public.tenant_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_photos FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.tenant_photos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.tenant_photos TO authenticated;

DROP POLICY IF EXISTS tenant_photos_select_member ON public.tenant_photos;
CREATE POLICY tenant_photos_select_member ON public.tenant_photos
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS tenant_photos_insert_manager ON public.tenant_photos;
CREATE POLICY tenant_photos_insert_manager ON public.tenant_photos
  FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

DROP POLICY IF EXISTS tenant_photos_delete_manager ON public.tenant_photos;
CREATE POLICY tenant_photos_delete_manager ON public.tenant_photos
  FOR DELETE TO authenticated
  USING (public.is_tenant_member(tenant_id, ARRAY['owner', 'admin']));

INSERT INTO storage.buckets (id, name, public)
VALUES ('tenant-photos', 'tenant-photos', true)
ON CONFLICT (id) DO UPDATE SET public = EXCLUDED.public;

DROP POLICY IF EXISTS tenant_photos_public_read ON storage.objects;
CREATE POLICY tenant_photos_public_read ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'tenant-photos');

DROP POLICY IF EXISTS tenant_photos_manager_upload ON storage.objects;
CREATE POLICY tenant_photos_manager_upload ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'tenant-photos'
    AND CASE
      WHEN (storage.foldername(name))[1]
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.is_tenant_member(
        ((storage.foldername(name))[1])::uuid,
        ARRAY['owner', 'admin']
      )
      ELSE false
    END
    AND EXISTS (
      SELECT 1
      FROM public.tenant_photos AS photo
      WHERE photo.object_path = name
    )
  );

DROP POLICY IF EXISTS tenant_photos_manager_delete ON storage.objects;
CREATE POLICY tenant_photos_manager_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'tenant-photos'
    AND CASE
      WHEN (storage.foldername(name))[1]
        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.is_tenant_member(
        ((storage.foldername(name))[1])::uuid,
        ARRAY['owner', 'admin']
      )
      ELSE false
    END
    AND EXISTS (
      SELECT 1
      FROM public.tenant_photos AS photo
      WHERE photo.object_path = name
    )
  );

CREATE OR REPLACE FUNCTION public.public_booking_photos(p_tenant_slug text)
RETURNS TABLE (object_path text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT photo.object_path
  FROM public.tenant_photos AS photo
  JOIN public.tenants AS tenant ON tenant.id = photo.tenant_id
  WHERE tenant.slug = p_tenant_slug
    AND tenant.status = 'active'
    AND tenant.activo
  ORDER BY photo.created_at, photo.id;
$$;

REVOKE ALL ON FUNCTION public.public_booking_photos(text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.public_booking_photos(text)
  TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
