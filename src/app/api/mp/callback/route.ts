import { createAdminClient } from "../../../../lib/supabase/admin";
import { createAuthenticatedClient } from "../../../../lib/supabase/auth-server";
import {
  exchangeAuthorizationCode,
  getAppUrl,
  getOAuthPkceCookieName,
  getOAuthStateHash,
  saveOAuthConnection,
} from "../../../../features/payments/server/mercado-pago";
import { getTenantMember } from "../../../../features/payments/server/tenant-authorization";

function configurationUrl(
  result: "connected" | "error" | "cancelled",
  pkceCookieName?: string,
) {
  const url = new URL("/admin/configuracion", getAppUrl());
  url.searchParams.set("mp", result);
  const headers = new Headers({ Location: url.toString() });
  if (pkceCookieName) {
    const secureCookie = new URL(getAppUrl()).protocol === "https:";
    headers.append(
      "Set-Cookie",
      `${pkceCookieName}=; Path=/api/mp/callback; Max-Age=0; HttpOnly; SameSite=Lax${secureCookie ? "; Secure" : ""}`,
    );
  }
  return new Response(null, { status: 302, headers });
}

function readCookie(request: Request, name: string) {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  for (const cookie of cookieHeader.split(";")) {
    const separator = cookie.indexOf("=");
    if (separator < 0) continue;
    if (cookie.slice(0, separator).trim() === name) {
      return cookie.slice(separator + 1).trim();
    }
  }
  return null;
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const state = requestUrl.searchParams.get("state");
  if (!state) return configurationUrl("error");

  let stateHash: string;
  try {
    stateHash = getOAuthStateHash(state);
  } catch (error) {
    console.error("[Mercado Pago OAuth] State inválido:", error);
    return configurationUrl("error");
  }
  const pkceCookieName = getOAuthPkceCookieName(stateHash);
  const finish = (result: "connected" | "error" | "cancelled") =>
    configurationUrl(result, pkceCookieName);

  const authClient = await createAuthenticatedClient();
  const {
    data: { user },
    error: userError,
  } = await authClient.auth.getUser();
  if (userError || !user) return finish("error");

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
    return finish("error");
  }
  if (!oauthState) return finish("error");
  if (requestUrl.searchParams.has("error")) return finish("cancelled");
  if (!code) return finish("error");

  const member = await getTenantMember(oauthState.tenant_id, ["owner"]);
  if (!member || member.userId !== user.id) return finish("error");

  const codeVerifier = readCookie(request, pkceCookieName);
  if (!codeVerifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
    console.error("[Mercado Pago OAuth] No se encontró un verifier PKCE válido.");
    return finish("error");
  }

  try {
    const tokens = await exchangeAuthorizationCode(code, codeVerifier);
    await saveOAuthConnection(oauthState.tenant_id, tokens);
  } catch (error) {
    console.error("[Mercado Pago OAuth] No se pudo completar la conexión:", error);
    return finish("error");
  }

  return finish("connected");
}
