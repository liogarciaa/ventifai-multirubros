import { notFound } from "next/navigation";
import { createClient } from "../../../lib/supabase/server";
import BookingExperience from "./booking-experience";
import "./booking.css";

export default async function BookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const supabase = await createClient();
  const tenantResult = await supabase.rpc("public_booking_tenants", {
    p_tenant_slug: slug,
  });

  if (tenantResult.error) throw new Error(tenantResult.error.message);
  const tenant = tenantResult.data[0];
  if (!tenant) notFound();

  if (!tenant.activo) {
    const initial = tenant.name.trim().charAt(0).toUpperCase();
    return (
      <main className="booking-page">
        <header className="booking-topbar">
          <span className="booking-brand">
            <span className="booking-brand-mark">{initial}</span>
            <span>{tenant.name}</span>
          </span>
          <span className="booking-secure">Ventifai</span>
        </header>
        <section className="booking-unavailable" role="status">
          <span aria-hidden="true">◷</span>
          <h1>Agenda temporalmente no disponible.</h1>
          <p>Contactá directamente con el local.</p>
        </section>
        <footer className="booking-footer">Sistema de turnos por <strong>Ventifai</strong></footer>
      </main>
    );
  }

  const [servicesResult, professionalsResult, professionalHoursResult, photosResult] = await Promise.all([
    supabase.rpc("public_booking_services", { p_tenant_slug: slug }),
    supabase.rpc("public_booking_professionals", { p_tenant_slug: slug }),
    supabase.rpc("public_booking_professional_hours", { p_tenant_slug: slug }),
    supabase.rpc("public_booking_photos", { p_tenant_slug: slug }),
  ]);

  if (servicesResult.error) throw new Error(servicesResult.error.message);
  if (professionalsResult.error) throw new Error(professionalsResult.error.message);
  if (professionalHoursResult.error) throw new Error(professionalHoursResult.error.message);
  if (photosResult.error) throw new Error(photosResult.error.message);
  const galleryUrls = photosResult.data.map(({ object_path }) =>
    supabase.storage.from("tenant-photos").getPublicUrl(object_path).data.publicUrl,
  );

  return (
    <BookingExperience
      tenant={tenant}
      services={servicesResult.data}
      professionals={professionalsResult.data}
      professionalHours={professionalHoursResult.data}
      galleryUrls={galleryUrls}
    />
  );
}
