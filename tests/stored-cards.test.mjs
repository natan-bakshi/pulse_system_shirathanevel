// Offline regression tests: all entities and Invoice4U calls are in-memory fakes.
// Run: node --test tests/stored-cards.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { webcrypto } from "node:crypto";
globalThis.crypto ||= webcrypto;
globalThis.Deno = { serve: handler => handler };
const plugin = { name: "offline-adapters", setup(b) {
  b.onResolve({ filter: /^npm:@base44\/sdk/ }, () => ({ path: "sdk", namespace: "fake" }));
  b.onResolve({ filter: /^base44:runtime$/ }, () => ({ path: "runtime", namespace: "fake" }));
  b.onLoad({ filter: /.*/, namespace: "fake" }, args => ({ contents: args.path === "sdk"
    ? "export const createClientFromRequest = () => globalThis.__client;"
    : "export const secrets = { get: key => globalThis.__secrets[key] };" }));
}};
async function load(path) {
  const result = await build({ entryPoints: [path], bundle: true, platform: "node", format: "esm", write: false, plugins: [plugin] });
  return import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
}
const { default: handler } = await load("base44/functions/invoice4uStoredCards/entry.ts");
const core = await load("base44/shared/storedCards.ts");
const provider = await load("base44/shared/storedCardProvider.ts");
function fixture() {
  const db = {}, calls = [], logs = [], providerCustomers = new Map();
  let serial = 0, providerSerial = 9000;
  const entities = new Proxy({}, { get(_, name) {
    db[name] ||= [];
    const match = (row, query) => Object.entries(query).every(([key, value]) => row[key] === value);
    return {
      async get(id) { return structuredClone(db[name].find(r => r.id === id) || null); },
      async filter(query = {}, sort = "id", limit = 500, skip = 0) {
        return structuredClone(db[name].filter(r => match(r, query)).sort((a,b) => String(a[sort] || a.id).localeCompare(String(b[sort] || b.id))).slice(skip, skip + limit));
      },
      async list() { return structuredClone(db[name]); },
      async create(data) {
        if (globalThis.__failWrite?.(name, data)) throw new Error("simulated storage failure");
        const row = { id: name + "-" + (++serial), created_date: new Date().toISOString(), updated_date: new Date().toISOString(), ...structuredClone(data) };
        db[name].push(row); return structuredClone(row);
      },
      async update(id, data) {
        if (globalThis.__failWrite?.(name, data)) throw new Error("simulated storage failure");
        const row = db[name].find(r => r.id === id);
        assert.ok(row, name + " record exists");
        Object.assign(row, structuredClone(data), { updated_date: new Date().toISOString() });
        return structuredClone(row);
      },
      async updateMany(query, update) {
        let updated = 0;
        for (const row of db[name]) if (match(row, query)) { Object.assign(row, structuredClone(update.$set), { updated_date: new Date().toISOString() }); updated++; }
        return { success: true, updated };
      },
      async delete(id) { db[name] = db[name].filter(r => r.id !== id); }
    };
  } });
  const client = { entities, auth: { me: async () => ({ id: "admin", email: "admin@example.test", role: "admin" }) } };
  client.asServiceRole = client;
  globalThis.__client = client;
  globalThis.__secrets = { INVOICE4U_API_TOKEN_QA: "fake-qa-key" };
  globalThis.__failWrite = null;
  globalThis.fetch = async (url, options) => {
    const endpoint = String(url).split("/").pop(), payload = JSON.parse(options.body);
    calls.push({ endpoint, payload });
    if (endpoint === "CreateCustomer") {
      const customer = { ...payload.cu, ID: ++providerSerial, Errors: [] };
      providerCustomers.set(customer.ID, customer);
      return Response.json({ CreateCustomerResult: customer });
    }
    if (endpoint === "GetCustomerById") return Response.json({ GetCustomerByIdResult: providerCustomers.get(payload.custId) });
    if (endpoint === "GetClearingLogByParams") return Response.json(logs);
    if (endpoint === "ProcessApiRequestV2") {
      const r = payload.request;
      if (r.AddToken) return Response.json({ ProcessApiRequestV2Result: { ClearingRedirectUrl: "https://pay.example.test/" + r.CustomerId, Errors: [] } });
      const id = "provider-payment-" + calls.length;
      logs.push({ PaymentId: id, ClearingTraceId: "trace-" + id, IsSuccess: true, LogType: 2, TransactionType: 3,
        Amount: r.Sum, Currency: r.Currency === "NIS" ? 1 : 2, CreditNumber: "1111" });
      return Response.json({ ProcessApiRequestV2Result: { PaymentId: id, ClearingTraceId: "trace-" + id, DocumentId: "doc-" + id, DocumentNumber: "101", Errors: [] } });
    }
    throw new Error("Unexpected external call");
  };
  const config = { billing_enabled: "true", stored_cards_enabled: "true", stored_cards_cleanup: "off",
    invoice4u_env: "qa", stored_cards_env: "qa", invoice4u_clearing_company_type: "15", vat_rate: "18" };
  db.AppSettings = Object.entries(config).map(([setting_key, setting_value]) => ({ id: setting_key, setting_key, setting_value }));
  db.User = [{ id: "admin", role: "admin", email: "admin@example.test" }];
  db.BillingCustomer = [{ id: "customer", name: "QA Customer", phone: "0500000000", email: "qa@example.test", active_card_id: "card", busy_operation_id: "", revision: 0 }];
  db.StoredCard = [{ id: "card", customer_id: "customer", state: "active", provider_customer_id: "1234", environment: "qa",
    card_suffix: "1111", cleanup_pending: false, cleanup_notified: false }];
  db.Event = [{ id: "event", stored_card_qa_only: true, event_name: "QA event", billing_customer_id: "customer", status: "completed", primary_currency: "ILS",
    total_override: 100, total_override_includes_vat: true }];
  db.Event[0].closing_agreement_id="agreement";
  db.Event[0].event_date="2026-09-24";
  db.EventAgreement=[{id:"agreement",event_id:"event",active:true,customer_id:"customer",signed_at:"2026-01-01T00:00:00Z",revision:0,busy_operation:"",content_hash:"signed-hash",require_token:true,require_deposit:false,
    snapshot:{total:100,currency:"ILS",event_date:"2026-09-24",deposit:20,regular_cap:100,exceptional_cap:200,fee_config:{processing_fee_enabled:"false"},exceptional_notice:false},
    signature:{name:"Test",accepted:{token:true,regular:true,exceptional:true}}}];
  db.PaymentMilestone=[{id:"milestone",agreement_id:"agreement",event_id:"event",due_date:"2020-01-01",cumulative_amount:100}];
  const setConfig = (key, value) => { config[key] = value; const row = db.AppSettings.find(r => r.setting_key === key); if (row) row.setting_value = value; else db.AppSettings.push({ id: key, setting_key: key, setting_value: value }); };
  return { db, calls, logs, client, config, setConfig };
}
async function request(action, body = {}) {
  const response = await handler(new Request("https://pulse.example.test/functions/invoice4uStoredCards", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...body })
  }));
  return { status: response.status, data: await response.json() };
}
const chargeBody = { agreementHash:"signed-hash",milestoneId:"milestone",chargeKind:"regular",eventId: "event", customerId: "customer", cardId: "card", amount: 100, confirmedTotal: 100, currency: "ILS",
  requestKey: "12345678-1234-1234-1234-123456789012", description: "QA service" };

test("unauthorized users cannot access customer cards or invoke the provider", async () => {
  const f = fixture(); f.client.auth.me = async () => ({ id: "supplier", role: "user" });
  assert.equal((await request("status", { eventId: "event" })).status, 403);
  assert.equal((await request("charge", chargeBody)).status, 403);
  assert.equal(f.calls.length, 0);
});
test("disabled feature performs no mutation or provider call", async () => {
  const f = fixture(); f.setConfig("stored_cards_enabled", "false");
  assert.equal((await request("charge", chargeBody)).status, 403);
  assert.equal(f.calls.length, 0); assert.equal(f.db.Payment?.length || 0, 0);
});
test("missing QA key never falls back to production; production requires readiness", async () => {
  const f = fixture(); globalThis.__secrets = { INVOICE4U_API_TOKEN: "fake-production" };
  assert.equal((await request("charge", chargeBody)).status, 503);
  assert.equal(f.calls.length, 0);
  f.setConfig("stored_cards_env", "production"); f.db.StoredCard[0].environment = "production";
  assert.equal((await request("charge", chargeBody)).status, 503);
  assert.equal(f.calls.length, 0);
});

test("production capture requires explicit opt-in and never enables charging", async () => {
  const f = fixture();
  f.setConfig("stored_cards_env", "production");
  f.db.StoredCard[0].environment = "production";
  globalThis.__secrets = { INVOICE4U_API_TOKEN: "fake-production" };
  const setupBody = { customerId: "customer", consentConfirmed: true, consentReference: "Owner-authorized live capture test" };
  assert.equal((await request("setup", setupBody)).status, 503);
  assert.equal(f.calls.length, 0);
  f.setConfig("stored_cards_production_capture_enabled", "true");
  assert.equal((await request("setup", setupBody)).status, 200);
  const p = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  assert.equal(p.IsQaMode, false);
  assert.equal(p.IsDocCreate, false);
  assert.equal(p.CreditCardCompanyType, undefined);
  assert.equal(p.Sum, undefined);
  assert.equal(p.AddTokenAndCharge, undefined);
  f.logs.push({ PaymentId: "capture-live", ClearingTraceId: "trace-live", IsSuccess: true, LogType: 2,
    TransactionType: 1, Amount: 0, CreditNumber: "2222" });
  const payload = { Success: "True", TokenCaptureOnly: "True", TokenCaptureAndCharge: "False",
    OrderIdClientUsage: p.OrderIdClientUsage, CustomerId: String(p.CustomerId), PaymentId: "capture-live",
    ClearingTraceId: "trace-live", CardSuffix: "2222" };
  const r = await handler(new Request(p.CallBackUrl, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload) }));
  assert.equal(r.status, 200, await r.text());
  const cardId = f.db.BillingCustomer[0].active_card_id;
  assert.equal(f.db.StoredCard.find(c => c.id === cardId).state, "active");
  assert.equal((await request("charge", { ...chargeBody, cardId, purpose: "capture" })).status, 503);
  assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 0);
  assert.equal(f.db.Payment?.length || 0, 0);
  assert.equal(f.db.FinancialDocument?.length || 0, 0);
});
test("capture-only provider access refuses monetary requests", async () => {
  const f = fixture();
  const access = provider.providerAccess(f.config, "qa", "capture");
  for (const request of [
    { AddToken: true, Sum: 1 }, { ChargeWithToken: true },
    { AddToken: true, AddTokenAndCharge: true }, { AddToken: true, Refund: true },
    { AddToken: true, IsStandingOrderClearance: true }, { AddToken: true, IsDocCreate: true }
  ]) await assert.rejects(provider.providerCall(access, "ProcessApiRequestV2", { request }), e => e.status === 403);
  assert.equal(f.calls.length, 0);
});
test("capture opt-in does not replace credentials or admin authorization", async () => {
  const f = fixture(); f.setConfig("stored_cards_env", "production");
  f.setConfig("stored_cards_production_capture_enabled", "true");
  globalThis.__secrets = {};
  const body = { customerId: "customer", consentConfirmed: true, consentReference: "Test authorization" };
  assert.equal((await request("setup", body)).status, 503);
  globalThis.__secrets = { INVOICE4U_API_TOKEN: "fake-production" };
  f.client.auth.me = async () => ({ role: "user" });
  assert.equal((await request("setup", body)).status, 403);
  assert.equal(f.calls.length, 0);
});

test("status returns masked card metadata without provider identifiers", async () => {
  fixture(); const r = await request("status", { eventId: "event" });
  assert.equal(r.data.card.card_suffix, "1111");
  assert.equal(JSON.stringify(r.data).includes("provider_customer_id"), false);
});
test("customer cleanup checks all events, debt, pending payments and order of transitions", () => {
  const done = { status: "completed", balance: 0 };
  assert.equal(core.cleanupDecision([done]).eligible, true);
  for (const status of ["confirmed", "in_progress"]) assert.equal(core.cleanupDecision([done, { status, balance: 0 }]).eligible, false);
  assert.equal(core.cleanupDecision([done, { status: "cancelled", balance: 1 }]).eligible, false);
  assert.equal(core.cleanupDecision([{ status: "completed", balance: -100 }, { status: "completed", balance: 10 }]).eligible, false);
  assert.equal(core.cleanupDecision([{ ...done, pending: true }]).eligible, false);
  assert.equal(core.cleanupDecision([{ ...done, balance: NaN }]).eligible, false);
  assert.equal(core.cleanupDecision([], false).eligible, false);
  assert.equal(core.cleanupDecision([done], true).eligible, false);
  assert.equal(core.cleanupDecision([done, { status: "quote", balance: 500 }]).eligible, true);
});
test("manual removal clears only local card capability and preserves payments", async () => {
  const f = fixture(); f.db.Payment = [{ id: "old-payment", event_id: "event", amount: 100 }];
  const r = await request("remove", { customerId: "customer", cardId: "card" });
  assert.equal(r.data.removed, true); assert.equal(f.db.BillingCustomer[0].active_card_id, "");
  assert.equal(f.db.StoredCard[0].provider_customer_id, ""); assert.equal(f.db.Payment.length, 1); assert.equal(f.calls.length, 0);
  assert.equal((await request("charge", chargeBody)).status, 409);
});
test("old removal approval cannot remove a replacement card", async () => {
  const f = fixture(); f.db.BillingCustomer[0].active_card_id = "new-card";
  assert.equal((await request("remove", { customerId: "customer", cardId: "card" })).status, 409);
  assert.equal(f.db.BillingCustomer[0].active_card_id, "new-card");
});
test("eligibility removal rechecks a newly opened debt and releases lock", async () => {
  const f = fixture();
  const r = await request("remove", { customerId: "customer", cardId: "card", eligibleOnly: true });
  assert.equal(r.status, 409); assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  assert.equal(f.db.BillingCustomer[0].active_card_id, "card");
});
test("conditional customer lock admits one concurrent writer", async () => {
  const f = fixture(), customer = structuredClone(f.db.BillingCustomer[0]);
  const r = await Promise.allSettled([core.claimCustomer(f.client, customer, "a"), core.claimCustomer(f.client, customer, "b")]);
  assert.equal(r.filter(x => x.status === "fulfilled").length, 1);
  assert.equal(r.filter(x => x.status === "rejected").length, 1);
});
test("approved charge records payment and document exactly once on retry", async () => {
  const f = fixture();
  const first = await request("charge", chargeBody); assert.equal(first.data.state, "completed", JSON.stringify(first));
  const second = await request("charge", chargeBody); assert.equal(second.data.id, first.data.id);
  const chargeRequest = f.calls.find(c => c.payload.request?.ChargeWithToken).payload.request;
  assert.equal(chargeRequest.CreditCardCompanyType, 15);
  assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 1);
  assert.equal(f.db.Payment.length, 1); assert.equal(f.db.FinancialDocument.length, 1);
  assert.equal(f.db.Payment[0].payment_status, "completed");
});
test("simultaneous charge attempts send at most one provider request", async () => {
  const f = fixture();
  const r = await Promise.all([request("charge", chargeBody), request("charge", { ...chargeBody, requestKey: "22345678-1234-1234-1234-123456789012" })]);
  assert.equal(r.filter(x => x.data.state === "completed").length, 1);
  assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 1);
});
test("timeout is unknown, keeps payment pending and never retries the financial request", async () => {
  const f = fixture(); let sent = 0;
  globalThis.fetch = async () => { sent++; throw new Error("timeout after dispatch"); };
  const first = await request("charge", chargeBody); assert.equal(first.data.state, "unknown");
  assert.equal(f.db.Payment[0].payment_status, "pending"); assert.ok(f.db.BillingCustomer[0].busy_operation_id);
  const second = await request("charge", chargeBody); assert.equal(second.data.state, "unknown"); assert.equal(sent, 1);
});
test("accounting failure after provider approval is recovered without charging again", async () => {
  const f = fixture(); let fail = true;
  globalThis.__failWrite = (entity, data) => { if (fail && entity === "Payment" && data.payment_status === "completed") { fail = false; return true; } return false; };
  const first = await request("charge", chargeBody); assert.equal(first.data.state, "unknown");
  const result = await request("reconcile", { customerId: "customer", operationId: first.data.id });
  assert.equal(result.data.state, "completed", JSON.stringify(result));
  assert.equal(f.db.FinancialDocument.length, 1); assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 1);
});
test("mismatched amount or unresolved hosted payment prevents charging", async () => {
  const f = fixture();
  assert.equal((await request("charge", { ...chargeBody, confirmedTotal: 101 })).status, 409);
  f.db.Payment = [{ id: "pending", event_id: "event", amount: 100, payment_status: "pending" }];
  assert.equal((await request("charge", chargeBody)).status, 409); assert.equal(f.calls.length, 0);
});
test("setup requires company fallback for missing email and uses retrieved provider phone", async () => {
  const f = fixture(); f.db.BillingCustomer[0].email = "  "; f.db.BillingCustomer[0].phone = "  "; f.setConfig("billing_fallback_email","company@example.test");
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (!String(url).endsWith("GetCustomerById")) return originalFetch(url, options);
    const payload = JSON.parse(options.body); f.calls.push({ endpoint: "GetCustomerById", payload });
    return Response.json({ d: { GetCustomerByIdResult: { ID: payload.custId, Name: "Provider name", Cell: "0501111111", Email: "  ", Errors: [] } } });
  };
  assert.equal((await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Test" })).status, 200);
  const cu = f.calls.find(c => c.endpoint === "CreateCustomer").payload.cu;
  assert.equal(cu.Email, "company@example.test"); assert.equal("Cell" in cu, false);
  const r = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  assert.equal(r.FullName, "Provider name"); assert.equal(r.Phone, "0501111111"); assert.equal(r.Email, "company@example.test"); assert.equal(f.db.BillingCustomer[0].email, "  ");
  assert.deepEqual(f.calls.map(c => c.endpoint), ["CreateCustomer", "GetCustomerById", "ProcessApiRequestV2"]);
  assert.deepEqual(f.calls[1].payload, { token: "fake-qa-key", custId: r.CustomerId });
});
test("lookup retries missing customers without repeating creation or capture", async () => {
  const f = fixture(), originalFetch = globalThis.fetch; let attempts = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith("GetCustomerById") && ++attempts < 3)
      return Response.json({ Errors: [{ ID: 136, Error: "CustomerNotFound" }] });
    return originalFetch(url, options);
  };
  assert.equal((await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Test" })).status, 200);
  assert.equal(attempts, 3);
  assert.equal(f.calls.filter(c => c.endpoint === "CreateCustomer").length, 1);
  assert.equal(f.calls.filter(c => c.payload.request?.AddToken).length, 1);
});
test("unresolved lookup stops capture and preserves existing card while releasing the lock", async () => {
  const f = fixture(), originalFetch = globalThis.fetch; let attempts = 0;
  globalThis.fetch = async (url, options) => {
    if (String(url).endsWith("GetCustomerById")) { attempts++; return Response.json({ Errors: [{ ID: 37 }] }); }
    return originalFetch(url, options);
  };
  assert.equal((await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Test" })).status, 409);
  assert.equal(attempts, 3); assert.equal(f.calls.some(c => c.payload.request?.AddToken), false);
  assert.equal(f.db.CardSetupRequest[0].state, "failed"); assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  assert.equal(f.db.BillingCustomer[0].active_card_id, "card"); assert.equal(f.db.StoredCard[0].state, "active");
});
test("lookup never accepts another customer or retries an authorization failure", async () => {
  for (const result of [{ ID: 123, Name: "Other" }, { Errors: [{ ID: 80 }] }, { ID: 9001, Name: "Inactive", Active: false }]) {
    const f = fixture(), originalFetch = globalThis.fetch; let attempts = 0;
    globalThis.fetch = async (url, options) => {
      if (String(url).endsWith("GetCustomerById")) { attempts++; return Response.json(result); }
      return originalFetch(url, options);
    };
    assert.equal((await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Test" })).status, 400);
    assert.equal(attempts, 1); assert.equal(f.calls.some(c => c.payload.request?.AddToken), false);
    assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  }
});
const customerResolution = await load("base44/shared/resolveProviderCustomer.ts");
test("provider contact mapping prefers Cell, falls back to Phone, and omits missing details", () => {
  assert.deepEqual(customerResolution.providerCustomerFields({ Name: " Saved ", Cell: " 0501 ", Phone: "032", Email: " provider@example.test " }), { FullName: "Saved", Phone: "0501", Email: "provider@example.test" });
  assert.deepEqual(customerResolution.providerCustomerFields({ Name: "Saved", Cell: " ", Phone: " 032 " }), { FullName: "Saved", Phone: "032" });
  assert.deepEqual(customerResolution.providerCustomerFields({}), {});
});
test("setup creates a dedicated provider customer and no payment/document", async () => {
  const f = fixture();
  const r = await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Agreement QA-1" });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.equal(f.db.Payment?.length || 0, 0); assert.equal(f.db.FinancialDocument?.length || 0, 0);
  const payload = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  assert.deepEqual(f.calls.find(c => c.endpoint === "CreateCustomer").payload, {
    token: "fake-qa-key", cu: { Name: "QA Customer", Email: "qa@example.test", Cell: "0500000000", Active: true }
  });
  assert.equal(payload.AddToken, true); assert.equal(payload.IsDocCreate, false);
  assert.equal(payload.CreditCardCompanyType, undefined);
  assert.notEqual(String(payload.CustomerId), "1234"); assert.equal(payload.ChargeWithToken, undefined);
});
test("provider code 309 is preserved and a failed combined setup leaves no payer or event link", async () => {
  const f = fixture();
  f.db.Event[0].billing_customer_id = "";
  globalThis.fetch = async (url, options) => {
    const endpoint = String(url).split("/").pop(), payload = JSON.parse(options.body);
    f.calls.push({ endpoint, payload });
    if (endpoint === "CreateCustomer") return Response.json({ ID: 9901 });
    if (endpoint === "GetCustomerById") return Response.json({ ID: 9901, Name: "Temporary payer", Cell: "0520000000", Errors: [] });
    if (endpoint === "ProcessApiRequestV2") return Response.json({ ProcessApiRequestV2Result: {
      Errors: [{ ErrorCode: 309, ErrorMessage: "Terminal token service unavailable" }]
    } });
    throw new Error("Unexpected external call");
  };
  const result = await request("create_customer_and_setup", {
    eventId: "event", name: "Temporary payer", phone: "0520000000", email: "payer@example.test",
    consentConfirmed: true, consentReference: "Agreement TEST-309"
  });
  assert.equal(result.status, 400);
  assert.match(result.data.error, /309/);
  assert.equal(f.db.BillingCustomer.some(c => c.phone === "0520000000"), false);
  assert.equal(f.db.Event[0].billing_customer_id, "");
  assert.equal(f.db.StoredCard.filter(c => c.customer_id !== "customer").every(c => c.state === "cancelled"), true);
  assert.equal(f.db.Payment?.length || 0, 0);
});
test("combined payer setup becomes permanent only after token verification and notifies the admin", async () => {
  const f = fixture();
  f.db.Event[0].billing_customer_id = "";
  const created = await request("create_customer_and_setup", {
    eventId: "event", name: "New payer", phone: "0520000001", email: "new@example.test",
    consentConfirmed: true, consentReference: "Agreement NEW-1"
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  const customer = f.db.BillingCustomer.find(c => c.phone === "0520000001");
  assert.equal(customer.provisional, true);
  assert.equal(f.db.Event[0].billing_customer_id, customer.id);
  const p = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  f.logs.push({ PaymentId: "new-capture", ClearingTraceId: "new-trace", IsSuccess: true, LogType: 2,
    TransactionType: 1, Amount: 0, CreditNumber: "3333" });
  const payload = { Success: "True", TokenCaptureOnly: "True", TokenCaptureAndCharge: "False",
    OrderIdClientUsage: p.OrderIdClientUsage, CustomerId: String(p.CustomerId), PaymentId: "new-capture",
    ClearingTraceId: "new-trace", CardSuffix: "3333", CardBrandName: "Visa" };
  const callbackResponse = await handler(new Request(p.CallBackUrl, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload)
  }));
  assert.equal(callbackResponse.status, 200, await callbackResponse.text());
  assert.equal(f.db.BillingCustomer.find(c => c.id === customer.id).provisional, false);
  assert.ok(f.db.BillingCustomer.find(c => c.id === customer.id).active_card_id);
  assert.equal(f.db.InAppNotification.filter(n => n.template_type === "STORED_CARD_SAVED").length, 1);
});
test("verified setup callback activates new card and duplicate callback is harmless", async () => {
  const f = fixture();
  await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Agreement QA-1" });
  const p = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  f.logs.push({ PaymentId: "capture", ClearingTraceId: "capture-trace", IsSuccess: true, LogType: 2, TransactionType: 1, Amount: 0, CreditNumber: "2222" });
  const payload = { Success: "True", TokenCaptureOnly: "True", TokenCaptureAndCharge: "False",
    OrderIdClientUsage: p.OrderIdClientUsage, CustomerId: String(p.CustomerId), PaymentId: "capture",
    ClearingTraceId: "capture-trace", CardSuffix: "2222", CardBrandName: "Visa" };
  const make = () => new Request(p.CallBackUrl, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ Data: JSON.stringify(payload) }) });
  let r = await handler(make()); assert.equal(r.status, 200, await r.text());
  const cardId = f.db.BillingCustomer[0].active_card_id; assert.notEqual(cardId, "card");
  r = await handler(make()); assert.equal(r.status, 200);
  assert.equal(f.db.BillingCustomer[0].active_card_id, cardId);
  assert.equal(f.db.StoredCard.find(c => c.id === "card").state, "removed");
});
test("cancelled setup cannot reactivate a card; new setup remains available", async () => {
  const f = fixture();
  await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Agreement QA-1" });
  const url = f.calls.find(c => c.payload.request?.AddToken).payload.request.CallBackUrl;
  await request("cancel_setup", { customerId: "customer" });
  assert.equal((await handler(new Request(url, { method: "POST", body: "{}" }))).status, 403);
  assert.equal(f.db.BillingCustomer[0].active_card_id, "card");
  assert.equal((await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Agreement QA-2" })).status, 200);
});
test("payer deletion works with or without a card and unlinks every event", async () => {
  const f = fixture();
  f.db.Payment = [{ id: "history", event_id: "event", amount: 10, payment_status: "completed" }];
  f.db.BillingCustomer.push({ id: "no-card", name: "No Card", phone: "0509999999", active_card_id: "", busy_operation_id: "", revision: 0 });
  f.db.Event.push({ id: "event-2", event_name: "Second", billing_customer_id: "no-card", status: "quote" });
  f.db.Event.push({ id: "event-3", event_name: "Third", billing_customer_id: "no-card", status: "confirmed" });
  let result = await request("delete_customer", { customerId: "no-card" });
  assert.equal(result.status, 200);
  assert.equal(result.data.unlinkedEvents, 2);
  assert.equal(result.data.removedCard, false);
  assert.ok(f.db.BillingCustomer.find(c => c.id === "no-card").deleted_at);
  assert.equal(f.db.Event.filter(e => ["event-2", "event-3"].includes(e.id)).every(e => !e.billing_customer_id), true);
  result = await request("delete_customer", { customerId: "customer" });
  assert.equal(result.status, 200);
  assert.equal(result.data.removedCard, true);
  assert.equal(f.db.StoredCard[0].state, "removed");
  assert.equal(f.db.Event[0].billing_customer_id, "");
  assert.equal(f.db.Payment.length, 1);
  const listed = await request("list");
  assert.equal(listed.data.rows.some(r => ["customer", "no-card"].includes(r.customer.id)), false);
});
test("central list returns payers without cards so their checkboxes can be used", async () => {
  const f = fixture();
  f.db.BillingCustomer.push({ id: "no-card", name: "Searchable Orphan", phone: "0509999999", active_card_id: "", busy_operation_id: "", revision: 0 });
  const result = await request("list", { search: "orphan" });
  assert.equal(result.status, 200);
  assert.equal(result.data.rows.length, 1);
  assert.equal(result.data.rows[0].customer.id, "no-card");
  assert.equal(result.data.rows[0].card, null);
  assert.equal(result.data.rows[0].eligible, false);
});
test("approval notifications deduplicate, automatic mode removes locally", async () => {
  const f = fixture(); f.db.Payment = [{ id: "paid", event_id: "event", amount: 100, payment_status: "completed" }];
  f.setConfig("stored_cards_cleanup", "approval");
  await core.applyCleanup(f.client, "customer", f.config); await core.applyCleanup(f.client, "customer", f.config);
  assert.equal(f.db.InAppNotification.length, 1); assert.equal(f.db.StoredCard[0].cleanup_pending, true); assert.equal(f.calls.length, 0);
  f.setConfig("stored_cards_cleanup", "automatic"); await core.applyCleanup(f.client, "customer", f.config);
  assert.equal(f.db.BillingCustomer[0].active_card_id, ""); assert.equal(f.calls.length, 0);
});
test("log validation rejects wrong transaction, amount, currency and identity", () => {
  const expected = { paymentId: "p", traceId: "t", type: 3, amount: 100, currency: "ILS" };
  const valid = { PaymentId: "p", ClearingTraceId: "t", IsSuccess: true, LogType: 2, TransactionType: 3, Amount: 100, Currency: 1 };
  assert.equal(provider.matchClearingLog(valid, expected), true);
  for (const change of [{ PaymentId: "wrong" }, { Amount: 99 }, { Currency: 2 }, { TransactionType: 1 }, { IsSuccess: false }, { LogType: 1 }])
    assert.equal(provider.matchClearingLog({ ...valid, ...change }, expected), false);
});

test("reassignment cannot move an event away from a customer with a running charge", async () => {
  const f = fixture();
  f.db.BillingCustomer[0].busy_operation_id = "ongoing-charge";
  f.db.BillingCustomer.push({ id: "other", name: "Other", active_card_id: "", busy_operation_id: "", revision: 0 });
  const result = await request("bind", { eventId: "event", customerId: "other" });
  assert.equal(result.status, 409);
  assert.equal(f.db.Event[0].billing_customer_id, "customer");
  assert.equal(f.db.BillingCustomer.find(c => c.id === "other").busy_operation_id, "");
});
test("a card belonging to a different customer is never charged", async () => {
  const f = fixture(); f.db.StoredCard[0].customer_id = "different-customer";
  assert.equal((await request("charge", chargeBody)).status, 409);
  assert.equal(f.calls.length, 0);
});
test("idempotency key reuse with a different amount is rejected", async () => {
  const f = fixture();
  assert.equal((await request("charge", chargeBody)).data.state, "completed");
  const response = await request("charge", { ...chargeBody, amount: 50, confirmedTotal: 50 });
  assert.equal(response.status, 409);
  assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 1);
});
test("capture interrupted during local writes can be recovered without creating a second setup", async () => {
  const f = fixture();
  await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Agreement QA" });
  const p = f.calls.find(c => c.payload.request?.AddToken).payload.request;
  f.logs.push({ PaymentId: "capture", ClearingTraceId: "capture-trace", IsSuccess: true, LogType: 2, TransactionType: 1, Amount: 0, CreditNumber: "2222" });
  const payload = { Success: "True", TokenCaptureOnly: "True", TokenCaptureAndCharge: "False",
    OrderIdClientUsage: p.OrderIdClientUsage, CustomerId: String(p.CustomerId), PaymentId: "capture",
    ClearingTraceId: "capture-trace", CardSuffix: "2222" };
  let once = true;
  globalThis.__failWrite = (entity, data) => {
    if (once && entity === "StoredCard" && data.state === "active") { once = false; return true; } return false;
  };
  const response = await handler(new Request(p.CallBackUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }));
  assert.equal(response.status, 500);
  assert.equal(f.db.StoredCard.find(c => c.id === "card").state, "active");
  assert.equal(f.db.BillingCustomer[0].active_card_id, "card");
  const recovered = await request("recover_setup", { customerId: "customer" });
  assert.equal(recovered.status, 200, JSON.stringify(recovered));
  assert.notEqual(f.db.BillingCustomer[0].active_card_id, "card");
  assert.equal(f.calls.filter(c => c.payload.request?.AddToken).length, 1);
  assert.equal(f.calls.filter(c => c.payload.request?.ChargeWithToken).length, 0);
});
test("cleanup considers pending quote payments and pages beyond 500 payment rows", async () => {
  const f = fixture();
  f.db.Payment = Array.from({ length: 501 }, (_, i) => ({ id: "p-" + i.toString().padStart(4,"0"), event_id: "event", amount: i === 500 ? 100 : 0, payment_status: "completed" }));
  assert.equal((await core.customerEligibility(f.client, "customer", f.config)).eligible, true);
  f.db.Event.push({ id: "quote", billing_customer_id: "customer", status: "quote" });
  f.db.Payment.push({ id: "quote-payment", event_id: "quote", amount: 50, payment_status: "pending" });
  assert.equal((await core.customerEligibility(f.client, "customer", f.config)).eligible, false);
});
test("missing amount in capture log cannot be mistaken for zero", () => {
  assert.equal(provider.matchClearingLog({ IsSuccess: true, LogType: 2, PaymentId: "p", TransactionType: 1 },
    { paymentId: "p", type: 1, amount: 0 }), false);
});
test("all new entities restrict direct data access to admins", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const name of ["BillingCustomer","StoredCard","CardSetupRequest","StoredCardOperation"]) {
    const schema = JSON.parse(await readFile("base44/entities/" + name + ".jsonc", "utf8"));
    for (const op of ["read", "create", "update", "delete"]) assert.deepEqual(schema.rls[op], { user_condition: { role: "admin" } });
  }
});

test("QA and production settings are independent and QA cannot credit a real event", async () => {
  const f = fixture(); f.setConfig("invoice4u_env", "production");
  delete f.db.Event[0].stored_card_qa_only;
  assert.equal((await request("charge", chargeBody)).status, 409);
  assert.equal(f.calls.length, 0);
  f.db.Event[0].stored_card_qa_only = true;
  assert.equal((await request("charge", chargeBody)).data.state, "completed");
  assert.equal(f.calls.find(c => c.payload.request?.ChargeWithToken).payload.request.Invoice4UUserApiKey, "fake-qa-key");
});
test("failed notification creation is retried without duplicating delivered notices", async () => {
  const f = fixture(); f.setConfig("stored_cards_cleanup", "approval");
  f.db.Payment = [{ id: "paid", event_id: "event", amount: 100, payment_status: "completed" }];
  f.db.User.push({ id: "admin2", role: "admin", email: "second@example.test" });
  let once = true;
  globalThis.__failWrite = (entity, data) => {
    if (once && entity === "InAppNotification" && data.user_id === "admin2") { once = false; return true; } return false;
  };
  await assert.rejects(core.applyCleanup(f.client, "customer", f.config));
  assert.equal(f.db.InAppNotification.length, 1);
  await core.applyCleanup(f.client, "customer", f.config);
  assert.equal(f.db.InAppNotification.length, 2);
});
test("stored-card financial document retains the precise provider customer", async () => {
  const f = fixture(); await request("charge", chargeBody);
  assert.equal(f.db.FinancialDocument[0].customer_identifier, "1234");
});

test("hosted reservation and stored charge share the customer lock", async () => {
  const f = fixture();
  await core.claimCustomer(f.client, f.db.BillingCustomer[0], "charge-in-progress");
  await assert.rejects(() => core.reserveHostedPayment(f.client, f.db.Event[0], f.config, 100, "ILS", () => f.client.entities.Payment.create({ event_id: "event", payment_status: "pending" })), /בטיפול/);
  assert.equal(f.db.Payment?.length || 0, 0);
});
test("hosted pending reservation blocks stored charge and duplicate hosted requests", async () => {
  const f = fixture();
  const create = () => f.client.entities.Payment.create({ event_id: "event", amount: 100, payment_status: "pending" });
  await core.reserveHostedPayment(f.client, f.db.Event[0], f.config, 100, "ILS", create);
  assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  assert.equal((await request("charge", chargeBody)).status, 409);
  await assert.rejects(() => core.reserveHostedPayment(f.client, f.db.Event[0], f.config, 100, "ILS", create), /ממתין/);
  assert.equal(f.db.Payment.length, 1); assert.equal(f.calls.length, 0);
});
test("hosted reservation releases on write failure and does not affect disabled legacy flow", async () => {
  const f = fixture();
  await assert.rejects(() => core.reserveHostedPayment(f.client, f.db.Event[0], f.config, 100, "ILS", async () => { throw new Error("write failed"); }), /write failed/);
  assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  f.config.stored_cards_enabled = "false"; f.db.BillingCustomer[0].busy_operation_id = "other";
  assert.equal(await core.reserveHostedPayment(f.client, f.db.Event[0], f.config, 100, "ILS", async () => "legacy"), "legacy");
});


test("missing or changed signed consent prevents any charge", async()=>{
 const f=fixture();f.db.EventAgreement[0].signature.accepted.regular=false;
 assert.equal((await request("charge",chargeBody)).status,409);
 f.db.EventAgreement[0].signature.accepted.regular=true;
 assert.equal((await request("charge",{...chargeBody,agreementHash:"stale"})).status,409);
 f.db.EventAgreement[0].active=false;
 assert.equal((await request("charge",chargeBody)).status,409);
 assert.equal(f.calls.length,0);
});
test("milestone timing and cumulative amount are enforced",async()=>{
 const f=fixture();f.db.PaymentMilestone[0].due_date="2099-01-01";
 assert.equal((await request("charge",chargeBody)).status,409);
 f.db.PaymentMilestone[0].due_date="2020-01-01";f.db.PaymentMilestone[0].cumulative_amount=50;
 assert.equal((await request("charge",chargeBody)).status,409);
 assert.equal(f.calls.length,0);
});
test("exceptional charge uses separate cap and does not pay the event balance",async()=>{
 const f=fixture();
 const r=await request("charge",{...chargeBody,chargeKind:"exceptional",milestoneId:"",amount:150,confirmedTotal:150});
 assert.equal(r.data.state,"completed",JSON.stringify(r));
 assert.equal(f.db.Payment[0].charge_type,"exceptional");
 assert.equal(f.db.Payment[0].agreement_verified,true);
 const balance=await core.eventBalance(f.client,f.db.Event[0],f.config);
 assert.equal(balance.balance,100);
 const over=await request("charge",{...chargeBody,chargeKind:"exceptional",milestoneId:"",amount:60,confirmedTotal:60,requestKey:"22345678-1234-1234-1234-123456789012"});
 assert.equal(over.status,409);
 assert.equal(f.calls.filter(c=>c.payload.request?.ChargeWithToken).length,1);
});
test("notice must match exact amount and reason and waiting period",async()=>{
 const f=fixture();f.db.EventAgreement[0].snapshot.exceptional_notice=true;
 const body={...chargeBody,chargeKind:"exceptional",milestoneId:"",noticeId:"notice"};
 f.db.AgreementChargeNotice=[{id:"notice",agreement_id:"agreement",state:"accepted",amount:100,reason:chargeBody.description,available_at:"2099-01-01"}];
 assert.equal((await request("charge",body)).status,409);
 f.db.AgreementChargeNotice[0].available_at="2020-01-01";f.db.AgreementChargeNotice[0].amount=99;
 assert.equal((await request("charge",body)).status,409);
 assert.equal(f.calls.length,0);
 f.db.AgreementChargeNotice[0].amount=100;
 assert.equal((await request("charge",body)).data.state,"completed");
});


test("invalid customer IDs never reach AddToken and release setup state", async () => {
  for (const id of [-1, -2, -3, -4, 0, null, "invalid"]) {
    const f = fixture();
    globalThis.fetch = async (url, options) => {
      f.calls.push({ endpoint: String(url).split("/").pop(), payload: JSON.parse(options.body) });
      return Response.json({ CreateCustomerResult: { ID: id } });
    };
    const r = await request("setup", { customerId: "customer", consentConfirmed: true, consentReference: "Test" });
    assert.equal(r.status, 400, String(id));
    assert.deepEqual(f.calls.map(c => c.endpoint), ["CreateCustomer"]);
    assert.equal(f.db.CardSetupRequest[0].state, "failed");
    assert.equal(f.db.BillingCustomer[0].busy_operation_id, "");
  }
});

const customerClient = await load("base44/shared/invoice4uClient.ts");
test("document customer creation uses documented fields and unwraps the WCF response", async () => {
  for (const identifier of ["", "123456789"]) {
    fixture(); const calls = [];
    globalThis.fetch = async (url, options) => {
      const endpoint = String(url).split("/").pop(), payload = JSON.parse(options.body);
      calls.push({ endpoint, payload });
      return Response.json({ d: { [endpoint + "Result"]: endpoint === "GetCustomers" ? { Response: [] } : { ID: 42 } } });
    };
    const id = await customerClient.invoice4uFindOrCreateCustomer("qa", "fake-key", {
      name: "Test", email: "test@example.test", phone: "0515518928", identifier
    });
    assert.equal(id, 42);
    assert.deepEqual(calls.find(c => c.endpoint === "CreateCustomer").payload, {
      token: "fake-key", cu: { Name: "Test", Email: "test@example.test", Cell: "0515518928", Active: true,
        ...(identifier ? { UniqueID: identifier } : {}) }
    });
    if (identifier) assert.deepEqual(calls[0].payload.cust, { UniqueID: identifier, Active: true });
  }
});
test("document customer lookup reuses the matching UniqueID without creating a duplicate", async () => {
  fixture(); const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, payload: JSON.parse(options.body) });
    return Response.json({ GetCustomersResult: { Response: [{ ID: 77, UniqueID: "123456789" }] } });
  };
  assert.equal(await customerClient.invoice4uFindOrCreateCustomer("qa", "fake-key", { name: "Test", identifier: "123456789" }), 77);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload.cust, { UniqueID: "123456789", Active: true });
});
test("document customer creation rejects provider conflict IDs", async () => {
  for (const id of [-1, -2, -3, -4, 0]) {
    fixture();
    globalThis.fetch = async url => Response.json(String(url).endsWith("GetCustomers") ? { Response: [] } : { ID: id });
    await assert.rejects(customerClient.invoice4uFindOrCreateCustomer("qa", "fake-key", { name: "Test" }), /לא ניתן ליצור לקוח/);
  }
});

test("missing or invalid billing email blocks capture before calling provider", async()=>{
 for(const [email,fallback] of [["",""],["bad","valid@example.test"],["","invalid"]]){
  const f=fixture();f.db.BillingCustomer[0].email=email;f.setConfig("billing_fallback_email",fallback);
  const r=await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
  assert.equal(r.status,400);assert.equal(f.calls.length,0);
  assert.equal(f.db.BillingCustomer[0].busy_operation_id,"");
 }
});
test("minimal correlated callback verifies against provider and uses provider suffix",async()=>{
 const f=fixture();await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
 const p=f.calls.find(c=>c.payload.request?.AddToken).payload.request;
 f.logs.push({PaymentId:"minimal",ClearingTraceId:"trace-minimal",IsSuccess:true,LogType:2,TransactionType:1,Amount:0,CreditNumber:"4321"});
 const r=await handler(new Request(p.CallBackUrl,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({Success:true,OrderIdClientUsage:p.OrderIdClientUsage,PaymentId:"minimal",ClearingTraceId:"trace-minimal"})}));
 assert.equal(r.status,200,await r.text());assert.equal(f.db.CardSetupRequest[0].state,"verified");
 assert.equal(f.db.StoredCard.find(c=>c.id===f.db.BillingCustomer[0].active_card_id).card_suffix,"4321");
});
test("delayed capture log keeps identifiers and recovers without another capture or charge",async()=>{
 const f=fixture();await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
 const p=f.calls.find(c=>c.payload.request?.AddToken).payload.request;
 const r=await handler(new Request(p.CallBackUrl,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({Success:true,OrderIdClientUsage:p.OrderIdClientUsage,PaymentId:"delayed",ClearingTraceId:"trace-delayed"})}));
 assert.equal(r.status,200,await r.text());
 assert.equal(f.db.CardSetupRequest[0].provider_payment_id,"delayed");
 assert.notEqual(f.db.CardSetupRequest[0].state,"verified");
 f.logs.push({PaymentId:"delayed",ClearingTraceId:"trace-delayed",IsSuccess:true,LogType:2,TransactionType:1,Amount:0,CreditNumber:"4321"});
 const recovered=await request("recover_setup",{customerId:"customer"});
 assert.equal(recovered.status,200,JSON.stringify(recovered));
 assert.equal(f.db.CardSetupRequest[0].state,"verified");
 assert.equal(f.calls.filter(c=>c.payload.request?.AddToken).length,1);
 assert.equal(f.calls.filter(c=>c.payload.request?.ChargeWithToken).length,0);
});
test("authenticated callback suffix activates a card before provider log is searchable",async()=>{
  const f=fixture();await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
  const p=f.calls.find(c=>c.payload.request?.AddToken).payload.request;
  const payload={Success:"True",TokenCaptureOnly:"True",OrderIdClientUsage:p.OrderIdClientUsage,CustomerId:String(p.CustomerId),PaymentId:"late",CardSuffix:"9876"};
  const response=await handler(new Request(p.CallBackUrl,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}));
  assert.equal(response.status,200,await response.text());
  assert.equal(f.db.CardSetupRequest[0].state,"verified");
  assert.equal(f.db.StoredCard.find(c=>c.id===f.db.BillingCustomer[0].active_card_id).card_suffix,"9876");
  assert.equal(f.db.BillingCustomer[0].busy_operation_id,"");
  assert.equal(f.calls.filter(c=>c.payload.request?.ChargeWithToken).length,0);
});
test("missing setup releases orphaned lock and stale verifying can be cancelled",async()=>{
  const f=fixture();f.db.BillingCustomer[0].busy_operation_id="setup:missing";
  assert.equal((await request("recover_setup",{customerId:"customer"})).status,200);
  assert.equal(f.db.BillingCustomer[0].busy_operation_id,"");
  f.db.BillingCustomer[0].busy_operation_id="setup:missing-again";
  assert.equal((await request("cancel_setup",{customerId:"customer"})).status,200);
  assert.equal(f.db.BillingCustomer[0].busy_operation_id,"");
  await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
  const setup=f.db.CardSetupRequest[0];setup.state="verifying";
  assert.equal((await request("cancel_setup",{customerId:"customer"})).status,409);
  setup.updated_date=new Date(Date.now()-301000).toISOString();
  assert.equal((await request("cancel_setup",{customerId:"customer"})).status,200);
  assert.equal(setup.state,"cancelled");assert.equal(f.db.BillingCustomer[0].busy_operation_id,"");
});
test("old transient hosted lock releases, fresh lock and financial charge stay locked",async()=>{
  const f=fixture(), c=f.db.BillingCustomer[0];
  c.busy_operation_id="hosted:abandoned";c.updated_date=new Date().toISOString();
  assert.equal((await request("force_release",{customerId:"customer"})).status,409);
  c.updated_date=new Date(Date.now()-601000).toISOString();
  assert.equal((await request("force_release",{customerId:"customer"})).status,200);
  assert.equal(c.busy_operation_id,"");
  c.busy_operation_id="charge-id";c.updated_date=new Date(Date.now()-601000).toISOString();
  assert.equal((await request("force_release",{customerId:"customer"})).status,409);
  assert.equal(c.busy_operation_id,"charge-id");
});
test("uncorrelated zero-value provider log cannot activate a card",async()=>{
 const f=fixture();await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
 f.logs.push({PaymentId:"unknown",ClearingTraceId:"unknown-trace",IsSuccess:true,LogType:2,TransactionType:1,Amount:0,CreditNumber:"4321"});
 assert.equal((await request("recover_setup",{customerId:"customer"})).status,409);
 assert.equal(f.db.BillingCustomer[0].active_card_id,"card");
});
test("status preserves expired pending capture for safe reconciliation",async()=>{
 const f=fixture();await request("setup",{customerId:"customer",consentConfirmed:true,consentReference:"Test"});
 f.db.CardSetupRequest[0].expires_at="2020-01-01T00:00:00Z";
 await request("status",{eventId:"event"});
 assert.equal(f.db.CardSetupRequest[0].state,"pending");
 assert.equal(f.calls.filter(c=>c.payload.request?.AddToken).length,1);
});
test("regular-only agreement denies exceptional quotes, notices and charges even with a forged consent flag",async()=>{
 const f=fixture(),a=f.db.EventAgreement[0];
 // Simulate inconsistent historical data: explicit opt-out has precedence.
 a.snapshot.exceptional_enabled=false;
 a.signature.accepted.exceptional=true;
 const exceptional={...chargeBody,chargeKind:"exceptional",milestoneId:""};
 f.db.AgreementChargeNotice=[{id:"old-notice",agreement_id:"agreement",state:"accepted",amount:100}];
 const ctx=await request("charge_context",chargeBody);assert.equal(ctx.status,200);assert.deepEqual(ctx.data.notices,[]);
 for(const action of ["quote","charge_notice","charge"])assert.equal((await request(action,exceptional)).status,409,action);
 assert.equal(f.calls.length,0);assert.equal(f.db.AgreementChargeNotice.length,1);
 assert.equal(f.db.Payment?.length||0,0);
 const regular=await request("charge",chargeBody);assert.equal(regular.data.state,"completed",JSON.stringify(regular));
 assert.equal(f.db.Payment[0].charge_type,"regular");
});
