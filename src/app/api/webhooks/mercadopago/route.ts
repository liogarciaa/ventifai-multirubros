import {
  getWebhookEventKey,
  verifyMercadoPagoWebhookSignature,
} from "../../../../features/payments/server/mercado-pago";
import { processMercadoPagoWebhookEvent } from "../../../../features/payments/server/process-mercado-pago-webhook";
import { createAdminClient } from "../../../../lib/supabase/admin";

function acknowledged() {
  return Response.json(
    { received: true },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    if (rawBody.length > 64 * 1024) {
      console.warn("[Mercado Pago webhook] Notificación descartada por tamaño.");
      return acknowledged();
    }

    let payload: unknown = {};
    if (rawBody) {
      try {
        payload = JSON.parse(rawBody);
      } catch {
        console.warn("[Mercado Pago webhook] JSON inválido.");
        return acknowledged();
      }
    }
    if (!isRecord(payload)) return acknowledged();

    const requestUrl = new URL(request.url);
    const data = isRecord(payload.data) ? payload.data : {};
    const queryDataId =
      requestUrl.searchParams.get("data.id") ??
      requestUrl.searchParams.get("id");
    const dataId =
      typeof data.id === "string" || typeof data.id === "number"
        ? String(data.id)
        : queryDataId;
    const topic =
      typeof payload.type === "string"
        ? payload.type
        : requestUrl.searchParams.get("type");
    if ((topic !== "order" && topic !== "orders") || !dataId) {
      return acknowledged();
    }

    const validSignature = verifyMercadoPagoWebhookSignature(
      request.headers.get("x-signature"),
      request.headers.get("x-request-id"),
      dataId,
    );
    if (!validSignature) {
      console.warn("[Mercado Pago webhook] Firma inválida.");
      return acknowledged();
    }

    const eventKey = getWebhookEventKey(
      typeof payload.id === "string" || typeof payload.id === "number"
        ? payload.id
        : undefined,
      rawBody,
    );
    const admin = createAdminClient();
    const { error: insertError } = await admin
      .from("mercado_pago_webhook_events")
      .upsert(
        {
          event_key: eventKey,
          mp_order_id: dataId,
          topic,
          action:
            typeof payload.action === "string" ? payload.action : null,
        },
        { onConflict: "event_key", ignoreDuplicates: true },
      );
    if (insertError) {
      console.error(
        "[Mercado Pago webhook] No se pudo guardar la notificación:",
        insertError.message,
      );
      return acknowledged();
    }

    try {
      await processMercadoPagoWebhookEvent(eventKey);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Error no identificado.";
      console.error("[Mercado Pago webhook] Quedó pendiente:", message);
      const { data: pendingEvent, error: pendingEventError } = await admin
        .from("mercado_pago_webhook_events")
        .select("attempts")
        .eq("event_key", eventKey)
        .eq("status", "pending")
        .maybeSingle();
      if (pendingEventError) {
        console.error(
          "[Mercado Pago webhook] No se pudo cargar el contador de intentos:",
          pendingEventError.message,
        );
        return acknowledged();
      }
      if (!pendingEvent) return acknowledged();
      const { error: updateError } = await admin
        .from("mercado_pago_webhook_events")
        .update({
          attempts: pendingEvent.attempts + 1,
          last_error: message.slice(0, 1000),
        })
        .eq("event_key", eventKey)
        .eq("status", "pending");
      if (updateError) {
        console.error(
          "[Mercado Pago webhook] No se pudo registrar el error:",
          updateError.message,
        );
      }
    }
    return acknowledged();
  } catch (error) {
    console.error("[Mercado Pago webhook] Error de recepción:", error);
    return acknowledged();
  }
}
