import { createAdminClient } from "../../../../lib/supabase/admin";
import { getTenantMember } from "../../../../features/payments/server/tenant-authorization";
import {
  createOAuthPkceChallenge,
  createOAuthState,
  getAppUrl,
  getAuthorizationUrl,
  getOAuthPkceCookieName,
} from "../../../../features/payments/server/mercado-pago";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const tenantId = requestUrl.searchParams.get("tenant_id");
  if (!tenantId || !UUID_PATTERN.test(tenantId)) {
    return Response.json({ error: "Negocio inválido." }, { status: 400 });
  }

  const member = await getTenantMember(tenantId, ["owner"]);
  if (!member) {
    return Response.json(
      { error: "Solo el dueño del negocio puede conectar Mercado Pago." },
      { status: 403 },
    );
  }

  const { state, stateHash } = createOAuthState();
  const { verifier, challenge } = createOAuthPkceChallenge();
  const admin = createAdminClient();
  const { error } = await admin.from("mercado_pago_oauth_states").insert({
    state_hash: stateHash,
    tenant_id: tenantId,
    user_id: member.userId,
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (error) {
    console.error("[Mercado Pago OAuth] No se pudo guardar el state:", error.message);
    return Response.json(
      { error: "No se pudo iniciar la conexión con Mercado Pago." },
      { status: 500 },
    );
  }

  const secureCookie = new URL(getAppUrl()).protocol === "https:";
  const cookieName = getOAuthPkceCookieName(stateHash);
  return new Response(null, {
    status: 302,
    headers: {
      Location: getAuthorizationUrl(state, challenge).toString(),
      "Set-Cookie": `${cookieName}=${verifier}; Path=/api/mp/callback; Max-Age=600; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
    },
  });
}
