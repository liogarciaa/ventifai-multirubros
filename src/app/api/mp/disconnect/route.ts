import { createAdminClient } from "../../../../lib/supabase/admin";
import { getAppUrl } from "../../../../features/payments/server/mercado-pago";
import { getTenantMember } from "../../../../features/payments/server/tenant-authorization";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).origin !== getAppUrl()) {
    return Response.json({ error: "Origen no permitido." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Solicitud inválida." }, { status: 400 });
  }
  if (
    typeof body !== "object" ||
    body === null ||
    !("tenantId" in body) ||
    typeof body.tenantId !== "string" ||
    !UUID_PATTERN.test(body.tenantId)
  ) {
    return Response.json({ error: "Negocio inválido." }, { status: 400 });
  }

  const tenantId = body.tenantId;
  const member = await getTenantMember(tenantId, ["owner"]);
  if (!member) {
    return Response.json(
      { error: "Solo el dueño puede desconectar Mercado Pago." },
      { status: 403 },
    );
  }

  const admin = createAdminClient();
  const { count, error: paymentsError } = await admin
    .from("payments")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .in("status", ["created", "pending"]);
  if (paymentsError) {
    console.error("[Mercado Pago] No se pudieron verificar pagos pendientes:", paymentsError.message);
    return Response.json(
      { error: "No se pudo comprobar si hay pagos pendientes." },
      { status: 500 },
    );
  }
  if ((count ?? 0) > 0) {
    return Response.json(
      {
        error:
          "No se puede desconectar mientras haya señas pendientes de acreditación.",
      },
      { status: 409 },
    );
  }

  const { error } = await admin
    .from("mercado_pago_connections")
    .delete()
    .eq("tenant_id", tenantId);
  if (error) {
    console.error("[Mercado Pago] No se pudo desconectar la cuenta:", error.message);
    return Response.json(
      { error: "No se pudo desconectar la cuenta de Mercado Pago." },
      { status: 500 },
    );
  }
  return Response.json({ connected: false });
}
