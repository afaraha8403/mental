/** Returns true when the owner holds a `pro` entitlement that is active right now. */
export async function hasActivePro(
  env: Env,
  ownerType: "account" | "team",
  ownerId: string,
): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 AS yes FROM entitlements WHERE owner_type = ?1 AND owner_id = ?2 AND feature = 'pro' AND starts_at <= ?3 AND (ends_at IS NULL OR ends_at > ?3) LIMIT 1",
  )
    .bind(ownerType, ownerId, Date.now())
    .first();
  return row !== null;
}
