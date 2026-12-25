import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createAdminClient } from "../../../lib/supabase/admin";
import type { Database } from "../../../lib/supabase/database.types";

type Connection =
  Database["public"]["Tables"]["mercado_pago_connections"]["Row"];
type MercadoPagoOrder = {
  id: string;
  status: string;
  external_reference: string;
  total_amount: string;
  total_paid_amount: string;
  currency: string;
  user_id?: string | number;
  transactions?: {
    payments?: Array<{
      id?: string;
      status?: string;
      amount?: string;
      paid_amount?: string;
    }>;
  };
};
type MercadoPagoPaymentStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled"
  | "refunded"
  | "charged_back";

type OAuthTokenResponse = {
  access_token: string;
  refresh_token: string;
  user_id: string | number;
  expires_in: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonResponse(response: Response) {
  const text = await response.text();
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Mercado Pago devolvió una respuesta no válida.");
  }
  if (!isRecord(value)) {
    throw new Error("Mercado Pago devolvió una respuesta no válida.");
  }
  if (!response.ok) {
    const message =
      typeof value.message === "string"
        ? value.message
        : `Error HTTP ${response.status}`;
    throw new Error(`Mercado Pago: ${message}`);
  }
  return value;
}

function requireEnvironment(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Falta configurar ${name}.`);
  return value;
}

function encryptionKey() {
  const encoded = requireEnvironment("MP_TOKEN_ENCRYPTION_KEY");
  const value = Buffer.from(encoded, "base64");
  if (value.length !== 32 || value.toString("base64") !== encoded) {
    throw new Error("MP_TOKEN_ENCRYPTION_KEY debe ser una clave Base64 de 32 bytes.");
  }
  return value;
}

function oauthStateSecret() {
  const secret = requireEnvironment("MP_OAUTH_STATE_SECRET");
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("MP_OAUTH_STATE_SECRET debe tener al menos 32 bytes.");
  }
  return secret;
}

export function encryptMercadoPagoToken(token: string, tenantId: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(tenantId, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(token, "utf8"),
    cipher.final(),
  ]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")}`;
}

function decryptMercadoPagoToken(encryptedToken: string, tenantId: string) {
  const [version, encoded] = encryptedToken.split(".");
  if (version !== "v1" || !encoded) {
    throw new Error("El token guardado de Mercado Pago tiene un formato inválido.");
  }
  const packed = Buffer.from(encoded, "base64");
  if (packed.length <= 28) {
    throw new Error("El token guardado de Mercado Pago está incompleto.");
  }
  const iv = packed.subarray(0, 12);
  const authTag = packed.subarray(12, 28);
  const ciphertext = packed.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAAD(Buffer.from(tenantId, "utf8"));
  decipher.setAuthTag(authTag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

export function createOAuthState() {
  const nonce = randomBytes(32).toString("base64url");
  const signature = createHmac(
    "sha256",
    oauthStateSecret(),
  )
    .update(nonce)
    .digest("base64url");
  const state = `${nonce}.${signature}`;
  return {
    state,
    stateHash: createHash("sha256").update(state).digest("hex"),
  };
}

export function getOAuthStateHash(state: string) {
  const [nonce, signature, extra] = state.split(".");
  if (!nonce || !signature || extra) {
    throw new Error("El estado OAuth de Mercado Pago es inválido.");
  }
  const receivedSignature = Buffer.from(signature, "base64url");
  const expectedSignature = createHmac(
    "sha256",
    oauthStateSecret(),
  )
    .update(nonce)
    .digest();
  if (
    receivedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(receivedSignature, expectedSignature)
  ) {
    throw new Error("El estado OAuth de Mercado Pago no pasó la validación.");
  }
  return createHash("sha256").update(state).digest("hex");
}

export function createOAuthPkceChallenge() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256")
    .update(verifier)
    .digest("base64url");
  return { verifier, challenge };
}

export function getOAuthPkceCookieName(stateHash: string) {
  return `mp_oauth_pkce_${stateHash}`;
}

export function getMercadoPagoOAuthConfig() {
  return {
    clientId: requireEnvironment("MP_CLIENT_ID"),
    clientSecret: requireEnvironment("MP_CLIENT_SECRET"),
    redirectUri: requireEnvironment("MP_REDIRECT_URI"),
  };
}

export function getAuthorizationUrl(state: string, codeChallenge: string) {
  const { clientId, redirectUri } = getMercadoPagoOAuthConfig();
  const authorizationUrl = new URL(
    "https://auth.mercadopago.com/authorization",
  );
  authorizationUrl.searchParams.set("client_id", clientId);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("platform_id", "mp");
  authorizationUrl.searchParams.set("scope", "offline_access read write");
  authorizationUrl.searchParams.set("redirect_uri", redirectUri);
  authorizationUrl.searchParams.set("state", state);
  authorizationUrl.searchParams.set("code_challenge", codeChallenge);
  authorizationUrl.searchParams.set("code_challenge_method", "S256");
  return authorizationUrl;
}

async function readOAuthTokenResponse(response: Response): Promise<OAuthTokenResponse> {
  const value = await readJsonResponse(response);
  if (
    typeof value.access_token !== "string" ||
    typeof value.refresh_token !== "string" ||
    (typeof value.user_id !== "string" &&
      typeof value.user_id !== "number") ||
    typeof value.expires_in !== "number" ||
    !Number.isFinite(value.expires_in) ||
    value.expires_in <= 0
  ) {
    throw new Error("Mercado Pago devolvió credenciales OAuth incompletas.");
  }
  return {
    access_token: value.access_token,
    refresh_token: value.refresh_token,
    user_id: value.user_id,
    expires_in: value.expires_in,
  };
}

export async function exchangeAuthorizationCode(
  code: string,
  codeVerifier: string,
) {
  const config = getMercadoPagoOAuthConfig();
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: codeVerifier,
  });
  const response = await fetch("https://api.mercadopago.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  return readOAuthTokenResponse(response);
}

async function refreshAccessToken(connection: Connection) {
  const config = getMercadoPagoOAuthConfig();
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: decryptMercadoPagoToken(
      connection.refresh_token_encrypted,
      connection.tenant_id,
    ),
  });
  const response = await fetch("https://api.mercadopago.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    cache: "no-store",
  });
  return readOAuthTokenResponse(response);
}

export async function saveOAuthConnection(
  tenantId: string,
  tokens: OAuthTokenResponse,
) {
  const admin = createAdminClient();
  const { error } = await admin.from("mercado_pago_connections").upsert(
    {
      tenant_id: tenantId,
      mp_user_id: String(tokens.user_id),
      access_token_encrypted: encryptMercadoPagoToken(
        tokens.access_token,
        tenantId,
      ),
      refresh_token_encrypted: encryptMercadoPagoToken(
        tokens.refresh_token,
        tenantId,
      ),
      mp_token_expires_at: new Date(
        Date.now() + tokens.expires_in * 1000,
      ).toISOString(),
      connected_at: new Date().toISOString(),
    },
    { onConflict: "tenant_id" },
  );
  if (error) throw new Error(`No se pudo guardar la conexión de Mercado Pago: ${error.message}`);
}

export async function getTenantAccessToken(tenantId: string) {
  const admin = createAdminClient();
  const { data: connection, error } = await admin
    .from("mercado_pago_connections")
    .select("*")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) throw new Error(`No se pudo cargar la conexión de Mercado Pago: ${error.message}`);

  if (!connection) {
    const fallbackToken = process.env.MP_ACCESS_TOKEN;
    const allowed =
      (process.env.NODE_ENV === "development" ||
        process.env.NODE_ENV === "test") &&
      process.env.MP_ALLOW_PLATFORM_TEST_FALLBACK === "true";
    if (!allowed || !fallbackToken) {
      throw new Error(
        "Este negocio debe conectar su cuenta de Mercado Pago antes de cobrar señas.",
      );
    }
    if (
      !fallbackToken.startsWith("TEST-") &&
      !fallbackToken.startsWith("APP_USR-")
    ) {
      throw new Error(
        "El fallback de Mercado Pago solo acepta un access token de prueba TEST- o APP_USR-.",
      );
    }
    return { accessToken: fallbackToken, mpUserId: null };
  }

  const expiresAt = new Date(connection.mp_token_expires_at).getTime();
  if (!Number.isFinite(expiresAt)) {
    throw new Error("La fecha de expiración del token de Mercado Pago es inválida.");
  }
  if (expiresAt > Date.now() + 5 * 60 * 1000) {
    return {
      accessToken: decryptMercadoPagoToken(
        connection.access_token_encrypted,
        tenantId,
      ),
      mpUserId: connection.mp_user_id,
    };
  }

  const tokens = await refreshAccessToken(connection);
  const { error: updateError } = await admin
    .from("mercado_pago_connections")
    .update({
      mp_user_id: String(tokens.user_id),
      access_token_encrypted: encryptMercadoPagoToken(
        tokens.access_token,
        tenantId,
      ),
      refresh_token_encrypted: encryptMercadoPagoToken(
        tokens.refresh_token,
        tenantId,
      ),
      mp_token_expires_at: new Date(
        Date.now() + tokens.expires_in * 1000,
      ).toISOString(),
    })
    .eq("tenant_id", tenantId);
  if (updateError) {
    throw new Error(`No se pudo renovar el token de Mercado Pago: ${updateError.message}`);
  }
  return {
    accessToken: tokens.access_token,
    mpUserId: String(tokens.user_id),
  };
}

export function getAppUrl() {
  const configuredUrl = requireEnvironment("APP_URL");
  const url = new URL(configuredUrl);
  const localHttp =
    url.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]") &&
    process.env.NODE_ENV !== "production";
  if (
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !localHttp)
  ) {
    throw new Error("APP_URL debe ser el origen HTTPS canónico o un origen localhost en desarrollo.");
  }
  return url.origin;
}

export function buildBookingReturnUrl(
  tenantSlug: string,
  appointmentId: string,
  paymentResult: "success" | "pending" | "failure",
) {
  const url = new URL(`/${encodeURIComponent(tenantSlug)}`, getAppUrl());
  url.searchParams.set("payment", paymentResult);
  url.searchParams.set("appointment_id", appointmentId);
  return url.toString();
}

export async function createCheckoutOrder(input: {
  accessToken: string;
  amount: number;
  appointmentId: string;
  customerEmail: string;
  expectedMpUserId: string | null;
  idempotencyKey: string;
  notificationUrl: string;
  serviceName: string;
  tenantSlug: string;
}) {
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new Error("El monto de la seña debe ser mayor que cero.");
  }
  const response = await fetch("https://api.mercadopago.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key": input.idempotencyKey,
    },
    body: JSON.stringify({
      type: "online",
      processing_mode: "manual",
      capture_mode: "automatic_async",
      total_amount: input.amount.toFixed(2),
      external_reference: input.appointmentId,
      expiration_time: "PT15M",
      notification_url: input.notificationUrl,
      payer: { email: input.customerEmail },
      description: `Seña: ${input.serviceName}`,
      items: [
        {
          title: `Seña: ${input.serviceName}`,
          quantity: 1,
          unit_price: input.amount.toFixed(2),
        },
      ],
      config: {
        online: {
          callback_url: input.notificationUrl,
          success_url: buildBookingReturnUrl(
            input.tenantSlug,
            input.appointmentId,
            "success",
          ),
          pending_url: buildBookingReturnUrl(
            input.tenantSlug,
            input.appointmentId,
            "pending",
          ),
          failure_url: buildBookingReturnUrl(
            input.tenantSlug,
            input.appointmentId,
            "failure",
          ),
          auto_return: "approved",
        },
      },
    }),
    cache: "no-store",
  });
  const order = await readJsonResponse(response);
  if (
    typeof order.id !== "string" ||
    typeof order.checkout_url !== "string" ||
    typeof order.status !== "string"
  ) {
    throw new Error("Mercado Pago no devolvió un link de pago válido.");
  }
  if (
    input.expectedMpUserId &&
    String(order.user_id) !== input.expectedMpUserId
  ) {
    throw new Error("Mercado Pago generó la orden para una cuenta inesperada.");
  }
  const checkoutUrl = new URL(order.checkout_url);
  const isMercadoPagoHost =
    checkoutUrl.hostname === "mercadopago.com.ar" ||
    checkoutUrl.hostname.endsWith(".mercadopago.com.ar") ||
    checkoutUrl.hostname === "mercadopago.com" ||
    checkoutUrl.hostname.endsWith(".mercadopago.com");
  if (checkoutUrl.protocol !== "https:" || !isMercadoPagoHost) {
    throw new Error("Mercado Pago devolvió un dominio de pago no permitido.");
  }
  return {
    id: order.id,
    status: order.status,
    checkoutUrl: checkoutUrl.toString(),
  };
}

export async function getMercadoPagoOrder(
  accessToken: string,
  orderId: string,
): Promise<MercadoPagoOrder> {
  const response = await fetch(
    `https://api.mercadopago.com/v1/orders/${encodeURIComponent(orderId)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    },
  );
  const value = await readJsonResponse(response);
  if (
    typeof value.id !== "string" ||
    typeof value.status !== "string" ||
    typeof value.external_reference !== "string" ||
    typeof value.total_amount !== "string" ||
    typeof value.total_paid_amount !== "string" ||
    !Number.isFinite(Number(value.total_amount)) ||
    !Number.isFinite(Number(value.total_paid_amount)) ||
    typeof value.currency !== "string" ||
    (value.user_id !== undefined &&
      typeof value.user_id !== "string" &&
      typeof value.user_id !== "number")
  ) {
    throw new Error("Mercado Pago devolvió una orden incompleta.");
  }

  let transactions: MercadoPagoOrder["transactions"];
  if (value.transactions !== undefined) {
    if (!isRecord(value.transactions)) {
      throw new Error("Mercado Pago devolvió transacciones inválidas.");
    }
    const payments = value.transactions.payments;
    if (payments !== undefined) {
      if (!Array.isArray(payments)) {
        throw new Error("Mercado Pago devolvió pagos inválidos.");
      }
      transactions = {
        payments: payments.map((payment) => {
          if (!isRecord(payment)) {
            throw new Error("Mercado Pago devolvió un pago inválido.");
          }
          for (const property of ["id", "status", "amount", "paid_amount"]) {
            if (
              payment[property] !== undefined &&
              typeof payment[property] !== "string"
            ) {
              throw new Error("Mercado Pago devolvió un pago inválido.");
            }
          }
          const optionalString = (key: string) => {
            const property = payment[key];
            if (property !== undefined && typeof property !== "string") {
              throw new Error("Mercado Pago devolvió un pago inválido.");
            }
            return property;
          };
          return {
            id: optionalString("id"),
            status: optionalString("status"),
            amount: optionalString("amount"),
            paid_amount: optionalString("paid_amount"),
          };
        }),
      };
    }
  }

  return {
    id: value.id,
    status: value.status,
    external_reference: value.external_reference,
    total_amount: value.total_amount,
    total_paid_amount: value.total_paid_amount,
    currency: value.currency,
    ...(value.user_id !== undefined ? { user_id: value.user_id } : {}),
    ...(transactions ? { transactions } : {}),
  };
}

export function getPaymentStatusFromOrder(
  orderStatus: string,
): MercadoPagoPaymentStatus {
  switch (orderStatus) {
    case "processed":
      return "approved";
    case "failed":
      return "rejected";
    case "canceled":
    case "expired":
      return "cancelled";
    case "refunded":
      return "refunded";
    case "charged_back":
      return "charged_back";
    default:
      return "pending";
  }
}

export function verifyMercadoPagoWebhookSignature(
  signatureHeader: string | null,
  requestId: string | null,
  dataId: string | null,
) {
  if (!signatureHeader || !requestId || !dataId) return false;
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (!secret) throw new Error("Falta configurar MP_WEBHOOK_SECRET.");

  const parts = new Map<string, string>();
  for (const part of signatureHeader.split(",")) {
    const separator = part.indexOf("=");
    if (separator > 0) {
      parts.set(
        part.slice(0, separator).trim(),
        part.slice(separator + 1).trim(),
      );
    }
  }
  const timestamp = parts.get("ts");
  const version = parts.get("v1");
  if (!timestamp || !version || !/^[a-f0-9]{64}$/i.test(version)) {
    return false;
  }
  const manifest = `id:${dataId};request-id:${requestId};ts:${timestamp};`;
  const expected = createHmac("sha256", secret).update(manifest).digest();
  const received = Buffer.from(version, "hex");
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}

export function getMercadoPagoOrderPayment(order: MercadoPagoOrder) {
  const payments = order.transactions?.payments ?? [];
  const processedPayment = payments.find(
    (payment) => payment.status === "processed",
  );
  return {
    paymentId: processedPayment?.id ?? payments[0]?.id ?? null,
    paidAmount: Number(order.total_paid_amount),
    currency: order.currency,
  };
}

export function getWebhookEventKey(
  eventId: string | number | undefined,
  rawBody: string,
) {
  if (eventId !== undefined) {
    return createHash("sha256").update(String(eventId)).digest("hex");
  }
  return createHash("sha256").update(rawBody).digest("hex");
}
