import "server-only";

import { createAuthenticatedClient } from "../../../lib/supabase/auth-server";

export async function getTenantMember(
  tenantId: string,
  allowedRoles: readonly string[],
) {
  const supabase = await createAuthenticatedClient();
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError) throw new Error(`No se pudo validar la sesión: ${userError.message}`);
  if (!user) return null;

  const { data: membership, error: membershipError } = await supabase
    .from("tenant_memberships")
    .select("role")
    .eq("tenant_id", tenantId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (membershipError) {
    throw new Error(`No se pudo validar el acceso al negocio: ${membershipError.message}`);
  }
  if (!membership || !allowedRoles.includes(membership.role)) return null;
  return { userId: user.id, role: membership.role };
}
