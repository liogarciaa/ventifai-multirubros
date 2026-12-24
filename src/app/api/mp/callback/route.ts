import { createAdminClient } from "../../../../lib/supabase/admin";
import { createAuthenticatedClient } from "../../../../lib/supabase/auth-server";
import {
  exchangeAuthorizationCode,
  getAppUrl,
  getOAuthStateHash,
  saveOAuthConnection,
} from "../../../../features/payments/server/mercado-pago";
import { getTenantMember } from "../../../../features/payments/server/tenant-authorization";

function configurationUrl(result: "connected" | "error" | "cancelled") {
  const url = new URL("/admin/configuracion", getAppUrl());
  url.searchParams.set("mp", result);
  return Response.redirect(url);
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const state = requestUrl.searchParams.get("state");
  if (!state) return configurationUrl("error");

  const authClient = await createAuthenticatedClient();
  const {
    data: { user },
    error: userError,
  } = await authClient.auth.getUser();
  if (userError || !user) return configurationUrl("error");

  let stateHash: string;
  try {
    stateHash = getOAuthStateHash(state);
  } catch (error) {
    console.error("[Mercado Pago OAuth] State inválido:", error);
    return configurationUrl("error");
  }

  const admin = createAdminClient();
  const now = new Date().toISOString();
  const { data: oauthState, error: stateError } = await admin
    .from("mercado_pago_oauth_states")
    .update({ consumed_at: now })
    .eq("state_hash", stateHash)
    .eq("user_id", user.id)
    .is("consumed_at", null)
    .gt("expires_at", now)
    .select("tenant_id")
    .maybeSingle();
  if (stateError) {
    console.error("[Mercado Pago OAuth] No se pudo consumir el state:", stateError.message);
    return configurationUrl("error");
  }
  if (!oauthState) return configurationUrl("error");
  if (requestUrl.searchParams.has("error")) return configurationUrl("cancelled");
  if (!code) return configurationUrl("error");

  const member = await getTenantMember(oauthState.tenant_id, ["owner"]);
  if (!member || member.userId !== user.id) return configurationUrl("error");

  try {
    const tokens = await exchangeAuthorizationCode(code);
    await saveOAuthConnection(oauthState.tenant_id, tokens);
  } catch (error) {
    console.error("[Mercado Pago OAuth] No se pudo completar la conexión:", error);
    return configurationUrl("error");
  }

  return configurationUrl("connected");
}
