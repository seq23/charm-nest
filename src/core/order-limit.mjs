// The order form's limit: at most ORDER_LIMIT requests from one address in ORDER_WINDOW_MS. It is set
// well above what a household or a stall sharing one connection sends. The counter lives in the
// existing login_attempts table under an "order:" key, apart from the sign-in counts.
export const ORDER_LIMIT = 20;
export const ORDER_WINDOW_MS = 10 * 60 * 1000;

// One statement, so two submissions at the same moment are both counted.
export const ORDER_SLOT_SQL = `INSERT INTO login_attempts(client_key,failed_count,first_failed_at,last_attempt_at) VALUES(?1,1,?2,?2)
ON CONFLICT(client_key) DO UPDATE SET
  failed_count = CASE WHEN first_failed_at <= ?3 THEN 1 ELSE MIN(failed_count + 1, ${ORDER_LIMIT + 1}) END,
  first_failed_at = CASE WHEN first_failed_at <= ?3 THEN ?2 ELSE first_failed_at END,
  last_attempt_at = ?2
RETURNING failed_count, first_failed_at`;

export const orderSlotArgs = (address, nowMs = Date.now()) =>
  [`order:${address}`, new Date(nowMs).toISOString(), new Date(nowMs - ORDER_WINDOW_MS).toISOString()];

export function orderSlot(row, nowMs = Date.now()) {
  if (row.failed_count <= ORDER_LIMIT) return { allowed: true };
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((Date.parse(row.first_failed_at) + ORDER_WINDOW_MS - nowMs) / 1000)) };
}
