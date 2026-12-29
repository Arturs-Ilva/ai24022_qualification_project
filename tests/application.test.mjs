import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { compiler, createHarness, textOf } from "./helpers/application-harness.mjs";

const require = createRequire(import.meta.url);

test("dashboard accepts repeated query parameters and uses their first values", async () => {
    const harness = createHarness();
    const Dashboard = harness.load("app/dashboard/page.tsx").default;
    const tree = await Dashboard({ searchParams: Promise.resolve({ q: ["R-001", "missing"], status: ["unpaid", "paid"], message: ["first", "second"] }) });
    const text = textOf(tree);
    assert.match(text, /R-001/);
    assert.match(text, /first/);
    assert.doesNotMatch(text, /second/);
});

test("company query failures do not show the company-creation form", async () => {
    const harness = createHarness({ errors: { companies: { message: "unavailable" } } });
    const Dashboard = harness.load("app/dashboard/page.tsx").default;
    const text = textOf(await Dashboard({ searchParams: Promise.resolve({}) }));
    assert.match(text, /Neizdevās ielādēt uzņēmumu/);
    assert.doesNotMatch(text, /Izveido uzņēmumu|Nav uzņēmuma/);
});

test("an invoice read failure hides all financial metrics and the empty-list message", async () => {
    const harness = createHarness({ errors: { invoices: { message: "unavailable" } } });
    const Dashboard = harness.load("app/dashboard/page.tsx").default;
    const text = textOf(await Dashboard({ searchParams: Promise.resolve({}) }));
    assert.equal((text.match(/Nav pieejams/g) || []).length, 3);
    assert.doesNotMatch(text, /0\.00|Nav atrasts neviens rēķins/);
});

test("a balance read failure hides the outstanding figure without losing loaded invoices", async () => {
    const harness = createHarness({ errors: { balances: { message: "unavailable" } } });
    const Dashboard = harness.load("app/dashboard/page.tsx").default;
    const text = textOf(await Dashboard({ searchParams: Promise.resolve({}) }));
    assert.match(text, /100\.00/);
    assert.match(text, /R-001/);
    assert.match(text, /Neizdevās pilnībā ielādēt maksājumu kopsummas/);
    assert.equal((text.match(/Nav pieejams/g) || []).length, 1);
});

test("dashboard loads all invoices and balances when the API cap is smaller than the requested page", async () => {
    const invoices = Array.from({ length: 5 }, (_, i) => ({ id: `i-${i}`, number: `R-${i}`, customer: "Acme", amount: 100, due_date: "2026-12-01", status: "partial", created_at: "2026-12-01T10:00:00Z" }));
    const balances = invoices.map(row => ({ invoice_id: row.id, paid: 25 }));
    const harness = createHarness({ invoices, balances, cap: 2 });
    const Dashboard = harness.load("app/dashboard/page.tsx").default;
    const text = textOf(await Dashboard({ searchParams: Promise.resolve({}) }));
    for (const row of invoices) assert.match(text, new RegExp(row.number));
    assert.match(text, /Rēķini kopā 5/);
    assert.match(text, /500\.00/);
    assert.match(text, /375\.00/);
    assert.deepEqual(harness.calls.filter(x => x.name === "invoices").map(x => x.from), [0, 2, 4]);
    assert.deepEqual(harness.calls.filter(x => x.name === "balances").map(x => x.from), [0, 2, 4]);
    assert.deepEqual(harness.calls.find(x => x.name === "invoices").orders, [["created_at", false], ["id", false]]);
});

const loadAllRows = compiler({})("app/dashboard/load-rows.ts").loadAllRows;

test("paging accepts a verified empty result", async () => {
    assert.deepEqual(await loadAllRows(async () => ({ data: [], error: null, count: 0 }), row => row.id), []);
});

test("paging rejects incomplete responses rather than returning a partial total", async () => {
    let page = 0;
    await assert.rejects(() => loadAllRows(async () => ({ data: page++ ? [] : [{ id: "a" }], error: null, count: 2 }), row => row.id), /pilnībā/);
});

test("paging rejects a changed record count", async () => {
    let page = 0;
    await assert.rejects(() => loadAllRows(async () => ({ data: [{ id: String(page) }], error: null, count: page++ ? 3 : 2 }), row => row.id), /dati mainījās/);
});

test("paging rejects duplicated records across pages", async () => {
    await assert.rejects(() => loadAllRows(async () => ({ data: [{ id: "a" }], error: null, count: 2 }), row => row.id), /dati mainījās/);
});

test("paging rejects a response without a complete record count", async () => {
    await assert.rejects(() => loadAllRows(async () => ({ data: [{ id: "a" }], error: null, count: null }), row => row.id), /pilnībā/);
});

test("authenticated visitors are redirected from the landing page", async () => {
    const Home = createHarness().load("app/page.tsx").default;
    await assert.rejects(() => Home({ searchParams: Promise.resolve({}) }), error => error.target === "/dashboard");
});

test("visitors without a session can use the landing page and repeated feedback values", async () => {
    const Home = createHarness({ user: null, authError: { name: "AuthSessionMissingError" } }).load("app/page.tsx").default;
    const text = textOf(await Home({ searchParams: Promise.resolve({ message: ["first", "second"] }) }));
    assert.match(text, /Pieslēgties/);
    assert.match(text, /first/);
    assert.doesNotMatch(text, /second|Sesiju neizdevās/);
});

test("landing page distinguishes an authentication-provider error from an absent session", async () => {
    const Home = createHarness({ user: null, authError: { name: "AuthRetryableFetchError" } }).load("app/page.tsx").default;
    const text = textOf(await Home({ searchParams: Promise.resolve({}) }));
    assert.match(text, /Sesiju neizdevās pārbaudīt/);
});

test("sign-out failures return an error rather than the success destination", async () => {
    const actions = createHarness({ signOutError: { message: "Provider unavailable" } }).load("app/actions.ts");
    await assert.rejects(() => actions.signOut(), error => decodeURIComponent(error.target || "").includes("Neizdevās izrakstīties: Provider unavailable"));
});

test("successful sign-out returns to the landing page", async () => {
    const actions = createHarness().load("app/actions.ts");
    await assert.rejects(() => actions.signOut(), error => error.target === "/");
});

test("deleting a missing invoice reports the missing record", async () => {
    const actions = createHarness({ mutationRows: [] }).load("app/actions.ts");
    const form = new FormData();
    form.set("id", "missing-invoice");
    await assert.rejects(() => actions.deleteInvoice(form), error => decodeURIComponent(error.target || "").includes("Rēķins nav atrasts"));
});

test("deleting an existing invoice retains the normal dashboard redirect", async () => {
    const actions = createHarness().load("app/actions.ts");
    const form = new FormData();
    form.set("id", "invoice-1");
    await assert.rejects(() => actions.deleteInvoice(form), error => error.target === "/dashboard");
});

test("updating a missing invoice reports the missing record", async () => {
    const actions = createHarness({ mutationRows: [] }).load("app/actions.ts");
    const form = new FormData();
    form.set("id", "missing-invoice");
    form.set("status", "paid");
    await assert.rejects(() => actions.changeStatus(form), error => decodeURIComponent(error.target || "").includes("Rēķins nav atrasts"));
});

test("bank import does not parse a file after a company lookup failure", async () => {
    const harness = createHarness({ errors: { companies: { message: "unavailable" } } });
    const actions = harness.load("app/actions.ts");
    const form = new FormData();
    form.set("company_id", "company-1");
    form.set("file", new File(["fixture"], "bank.csv"));
    await assert.rejects(() => actions.importBankStatement(form), error => decodeURIComponent(error.target || "").includes("Neizdevās ielādēt uzņēmumu"));
    assert.equal(harness.bankReads(), 0);
});

test("bank import feedback counts matched payments explicitly", async () => {
    const harness = createHarness({ bankPayments: [{ amount: 30 }, { amount: 30 }, { amount: 40 }], bankResult: { inserted: 3, matched: 3 } });
    const actions = harness.load("app/actions.ts");
    const form = new FormData();
    form.set("company_id", "company-1");
    form.set("file", new File(["fixture"], "bank.csv"));
    await assert.rejects(() => actions.importBankStatement(form), error => decodeURIComponent(error.target || "").includes("rēķiniem piesaistīti 3 maksājumi"));
});

test("middleware propagates every refreshed cookie to the request and response", async () => {
    const { NextRequest } = require("next/server");
    let calls = 0;
    const load = compiler({
        "@supabase/ssr": {
            createServerClient: (_url, _key, options) => ({ auth: { getUser: async () => {
                calls++;
                options.cookies.setAll([{ name: "session.0", value: "fresh-first", options: { path: "/", httpOnly: true } }]);
                options.cookies.setAll([{ name: "session.1", value: "fresh-second", options: { path: "/", httpOnly: true } }]);
                return { data: { user: { id: "user-1" } }, error: null };
            } } }),
        },
    });
    const request = new NextRequest("https://example.invalid/dashboard");
    const response = await load("middleware.ts").middleware(request);
    assert.equal(calls, 1);
    assert.equal(request.cookies.get("session.0").value, "fresh-first");
    assert.equal(request.cookies.get("session.1").value, "fresh-second");
    assert.equal(response.cookies.get("session.0").value, "fresh-first");
    assert.equal(response.cookies.get("session.1").value, "fresh-second");
    assert.match(response.headers.get("x-middleware-request-cookie"), /session\.0=fresh-first/);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
});

test("server client suppresses only explicitly read-only cookie writes", async () => {
    let cookieOptions;
    const load = compiler({
        "@supabase/ssr": { createServerClient: (_url, _key, options) => { cookieOptions = options.cookies; return {}; } },
        "next/headers": { cookies: async () => ({ getAll: () => [], set() { throw new Error("cookie write failed"); } }) },
    });
    const { getDb } = load("lib/supabase.ts");
    await getDb();
    assert.throws(() => cookieOptions.setAll([{ name: "session", value: "new", options: {} }]), /cookie write failed/);
    await getDb({ readOnlyCookies: true });
    assert.doesNotThrow(() => cookieOptions.setAll([{ name: "session", value: "new", options: {} }]));
});
