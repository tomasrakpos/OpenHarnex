/**
 * Shared helpers for the SQL test-suite.
 *
 * These tests run against a real PostgreSQL server with every migration
 * applied (scripts/apply-migrations.mjs). Set TEST_DATABASE_URL to enable
 * them; without it the suites are skipped.
 */
import pg from "pg";

export const databaseUrl = process.env.TEST_DATABASE_URL ?? "";
export const sqlEnabled = Boolean(databaseUrl);

export async function connect(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

let seq = 0;
export function uniqueEmail(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}@example.test`;
}

/** Insert an auth user; the on_auth_user_created trigger creates profile + credits. */
export async function createUser(client: pg.Client, prefix = "user"): Promise<string> {
  const res = await client.query<{ id: string }>(
    "insert into auth.users (email, raw_user_meta_data) values ($1, '{}'::jsonb) returning id",
    [uniqueEmail(prefix)],
  );
  return res.rows[0]!.id;
}

export async function balance(client: pg.Client, userId: string): Promise<number> {
  const res = await client.query<{ balance: string }>(
    "select balance from public.user_credits where user_id = $1",
    [userId],
  );
  return Number(res.rows[0]!.balance);
}

export async function profileCredits(client: pg.Client, userId: string): Promise<number> {
  const res = await client.query<{ credits: string }>("select credits from public.profiles where id = $1", [userId]);
  return Number(res.rows[0]!.credits);
}

export type DbRole = "anon" | "authenticated" | "service_role";

/**
 * Run `fn` inside a transaction as `role` with PostgREST-style JWT claims,
 * then roll everything back. Mirrors what PostgREST does per request.
 */
export async function asRole<T>(
  client: pg.Client,
  role: DbRole,
  userId: string | null,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query("begin");
  try {
    await client.query(`set local role ${role}`);
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(userId ? { sub: userId, role, aud: "authenticated" } : { role }),
    ]);
    const result = await fn();
    await client.query("rollback");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  }
}

export interface ReserveResult {
  ok: boolean;
  reservationId: string | null;
  reserved: number;
  available: number;
  balance: number;
}

export async function reserve(
  client: pg.Client,
  userId: string,
  amount: number,
  requestId: string | null = null,
  minRequired = 0.01,
): Promise<ReserveResult> {
  const res = await client.query(
    "select * from public.reserve_user_credits($1, $2, $3, $4)",
    [userId, amount, minRequired, requestId],
  );
  const row = res.rows[0] as Record<string, unknown>;
  return {
    ok: Boolean(row.ok),
    reservationId: (row.reservation_id as string | null) ?? null,
    reserved: Number(row.reserved_amount),
    available: Number(row.available_balance),
    balance: Number(row.balance),
  };
}

export async function commit(
  client: pg.Client,
  reservationId: string,
  amount: number,
  reason = "chat_usage",
): Promise<{ charged: number; balance: number }> {
  const res = await client.query("select * from public.commit_credit_reservation($1, $2, $3)", [
    reservationId,
    amount,
    reason,
  ]);
  const row = res.rows[0] as Record<string, unknown>;
  return { charged: Number(row.charged), balance: Number(row.balance) };
}

export async function release(client: pg.Client, reservationId: string): Promise<number> {
  const res = await client.query<{ release_credit_reservation: string }>(
    "select public.release_credit_reservation($1)",
    [reservationId],
  );
  return Number(res.rows[0]!.release_credit_reservation);
}

export async function reservationStatus(client: pg.Client, reservationId: string): Promise<string> {
  const res = await client.query<{ status: string }>("select status from public.credit_reservations where id = $1", [
    reservationId,
  ]);
  return res.rows[0]!.status;
}

/**
 * True when the statement was refused by privileges or RLS. The probe runs in
 * its own savepoint so one refusal does not abort the surrounding transaction.
 */
export async function denied(client: pg.Client, fn: () => Promise<unknown>): Promise<boolean> {
  await client.query("savepoint denied_probe");
  try {
    await fn();
    await client.query("rollback to savepoint denied_probe");
    return false;
  } catch (error) {
    await client.query("rollback to savepoint denied_probe").catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    return /permission denied|row-level security/i.test(message);
  }
}
