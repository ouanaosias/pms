import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";
import "dotenv/config";

const baseUrl = (process.env.BILLING_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const webhookSecret = process.env.BILLING_WEBHOOK_SECRET ?? "dev-billing-webhook-secret-change-me";
const databaseUrl = process.env.DATABASE_URL;

assert.ok(databaseUrl, "DATABASE_URL deve estar definida para o teste E2E de billing.");

function signHmac(rawBody: string, secret: string): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

function makeUnsignedJwt(userId: string, orgUnitCode: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ sub: userId, org_unit_code: orgUnitCode })).toString("base64url");
  return `${header}.${payload}.sig`;
}

async function httpJson(
  method: string,
  path: string,
  opts: { body?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(opts.body ? { "Content-Type": "application/json" } : {}),
      ...(opts.headers ?? {}),
    },
    body: opts.body,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function main(): Promise<void> {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  const suffix = crypto.randomUUID().slice(0, 8);
  const orgUnit = "ORG_MZ";
  const slug = `pf-mz-2027-guia`;
  const txId = `tx_e2e_${suffix}`;
  const eventId = `evt_e2e_${suffix}`;
  const refundEventId = `evt_refund_${suffix}`;
  const periodKey = new Date().toISOString().slice(0, 7);

  let userId = "";
  let planId = "";
  let subscriptionId = "";

  try {
    const userRes = await pool.query<{ id: string }>(`SELECT id FROM public.users ORDER BY id LIMIT 1`);
    assert.ok(userRes.rows.length > 0, "Nenhum utilizador encontrado em public.users.");
    userId = userRes.rows[0].id;

    // 1. GET /billing/entitlements sem JWT -> 401
    const unauth = await httpJson("GET", `/billing/entitlements?org_unit=${orgUnit}&slug=${slug}`);
    assert.equal(unauth.status, 401, "Esperado 401 sem JWT em /billing/entitlements.");

    // 2. POST /billing/webhooks com assinatura HMAC invalida -> 401
    const badSigBody = JSON.stringify({
      provider: "e2e_test",
      event_id: `evt_bad_${suffix}`,
      type: "invoice.past_due",
      org_unit_code: orgUnit,
    });
    const badSig = await httpJson("POST", "/billing/webhooks", {
      body: badSigBody,
      headers: { "x-billing-signature": "sha256=deadbeef" },
    });
    assert.equal(badSig.status, 401, "Esperado 401 com assinatura HMAC invalida.");

    // 3. Criar plano, licenca ativa e subscricao de teste
    const planRes = await pool.query<{ id: string }>(
      `INSERT INTO billing.plans (code, org_unit_code, name, currency, price_cents, interval_unit, quota_limit, is_active)
       VALUES ($1, $2, 'Plano E2E', 'MZN', 50000, 'month', 100, true)
       RETURNING id`,
      [`PLN_E2E_${suffix}`, orgUnit]
    );
    planId = planRes.rows[0].id;

    const subRes = await pool.query<{ id: string }>(
      `INSERT INTO billing.subscriptions (org_unit_code, user_id, plan_id, target_slug, status, current_period_end)
       VALUES ($1, $2, $3, $4, 'active', now() + interval '30 days')
       RETURNING id`,
      [orgUnit, userId, planId, slug]
    );
    subscriptionId = subRes.rows[0].id;

    await pool.query(
      `INSERT INTO billing.item_licenses (org_unit_code, user_id, item_slug, status, tx_id)
       VALUES ($1, $2, $3, 'active', $4)`,
      [orgUnit, userId, slug, txId]
    );

    const token = makeUnsignedJwt(userId, orgUnit);
    const entitled = await httpJson("GET", `/billing/entitlements?org_unit=${orgUnit}&slug=${slug}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(entitled.status, 200, "Esperado 200 em /billing/entitlements com licenca/subscricao ativa.");
    assert.equal(entitled.json.allowed, true);

    // 4. Webhook valido (200) e duplicado (409)
    const webhookBody = JSON.stringify({
      provider: "e2e_test",
      event_id: eventId,
      type: "invoice.past_due",
      org_unit_code: orgUnit,
      user_id: userId,
      slug,
      subscription_id: subscriptionId,
    });
    const wh1 = await httpJson("POST", "/billing/webhooks", {
      body: webhookBody,
      headers: { "x-billing-signature": signHmac(webhookBody, webhookSecret) },
    });
    assert.equal(wh1.status, 200, "Esperado 200 na primeira entrega do webhook.");

    const whDup = await httpJson("POST", "/billing/webhooks", {
      body: webhookBody,
      headers: { "x-billing-signature": signHmac(webhookBody, webhookSecret) },
    });
    assert.equal(whDup.status, 409, "Esperado 409 em webhook duplicado.");

    // 5. Revogacao via charge.refunded (200) e verificacao no Postgres
    const refundBody = JSON.stringify({
      provider: "e2e_test",
      event_id: refundEventId,
      type: "charge.refunded",
      org_unit_code: orgUnit,
      user_id: userId,
      slug,
      tx_id: txId,
      subscription_id: subscriptionId,
    });
    const whRefund = await httpJson("POST", "/billing/webhooks", {
      body: refundBody,
      headers: { "x-billing-signature": signHmac(refundBody, webhookSecret) },
    });
    assert.equal(whRefund.status, 200, "Esperado 200 no webhook de reembolso/revogacao.");

    const licCheck = await pool.query<{ status: string }>(
      `SELECT status FROM billing.item_licenses WHERE tx_id = $1`,
      [txId]
    );
    assert.equal(licCheck.rows[0]?.status, "refunded", "Licenca devia ficar refunded apos charge.refunded.");

    const subCheck = await pool.query<{ status: string }>(
      `SELECT status FROM billing.subscriptions WHERE id = $1`,
      [subscriptionId]
    );
    assert.equal(subCheck.rows[0]?.status, "refunded", "Subscricao devia ficar refunded apos charge.refunded.");

    // 6. Quota freemium esgotada -> 402 Payment Required
    await pool.query(
      `INSERT INTO billing.quota_usage (org_unit_code, user_id, period_key, consumed)
       VALUES ($1, $2, $3, 10)
       ON CONFLICT (org_unit_code, user_id, period_key)
       DO UPDATE SET consumed = 10, updated_at = now()`,
      [orgUnit, userId, periodKey]
    );

    const quotaExhausted = await httpJson(
      "GET",
      `/billing/entitlements?org_unit=${orgUnit}&slug=${encodeURIComponent(`non-licensed-${suffix}`)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    assert.equal(quotaExhausted.status, 402, "Esperado 402 quando quota freemium esta esgotada.");

    console.log("[test:billing-e2e] OK — HMAC, 401, 200, 409, revogacao e 402 validados.");
  } finally {
    await pool.query(`DELETE FROM billing.webhook_events WHERE provider = 'e2e_test'`).catch(() => undefined);
    await pool.query(`DELETE FROM billing.item_licenses WHERE tx_id = $1`, [txId]).catch(() => undefined);
    if (subscriptionId) {
      await pool.query(`DELETE FROM billing.subscriptions WHERE id = $1`, [subscriptionId]).catch(() => undefined);
    }
    if (planId) {
      await pool.query(`DELETE FROM billing.plans WHERE id = $1`, [planId]).catch(() => undefined);
    }
    if (userId) {
      await pool.query(
        `DELETE FROM billing.quota_usage WHERE org_unit_code = $1 AND user_id = $2 AND period_key = $3`,
        [orgUnit, userId, periodKey]
      ).catch(() => undefined);
    }
    await pool.end().catch(() => undefined);
  }
}

void main();