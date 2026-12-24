import { createAdminClient } from "../../../../lib/supabase/admin";
import { getTenantMember } from "../../../../features/payments/server/tenant-authorization";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const tenantId = new URL(request.url).searchParams.get("tenant_id");
  if (!tenantId || !UUID_PATTERN.test(tenantId)) {
    return Response.json({ error: "Negocio inválido." }, { status: 400 });
  }

  const member = await getTenantMember(tenantId, ["owner", "admin"]);
  if (!member) {
    return Response.json({ error: "No tenés acceso a este negocio." }, { status: 403 });
  }

  const admin = createAdminClient();
  const { data: connection, error } = await admin
    .from("mercado_pago_connections")
    .select("mp_user_id, connected_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) {
    console.error("[Mercado Pago] No se pudo consultar el estado:", error.message);
    return Response.json(
      { error: "No se pudo consultar la conexión de Mercado Pago." },
      { status: 500 },
    );
  }

  return Response.json(
    connection
      ? {
          connected: true,
          mpUserId: connection.mp_user_id,
          connectedAt: connection.connected_at,
        }
      : { connected: false, mpUserId: null, connectedAt: null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
