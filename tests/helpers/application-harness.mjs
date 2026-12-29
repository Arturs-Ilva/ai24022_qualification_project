import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

export function textOf(element) {
    if (element === undefined || element === null || typeof element === "boolean") return "";
    if (typeof element === "string" || typeof element === "number") return String(element);
    if (Array.isArray(element)) return element.map(textOf).join(" ");
    return textOf(element.props?.children);
}

export function compiler(overrides) {
    const cache = new Map();
    function load(relative) {
        const filename = path.resolve(project, relative);
        if (cache.has(filename)) return cache.get(filename).exports;
        const source = fs.readFileSync(filename, "utf8");
        const compiled = ts.transpileModule(source, {
            fileName: filename,
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
        }).outputText;
        const module = { exports: {} };
        cache.set(filename, module);
        const localRequire = name => {
            if (Object.hasOwn(overrides, name)) return overrides[name];
            if (name.startsWith(".")) {
                const candidate = path.resolve(path.dirname(filename), name);
                const resolved = [candidate, candidate + ".ts", candidate + ".tsx"].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
                return load(resolved);
            }
            return require(name);
        };
        new vm.Script("(function(exports, require, module) {\n" + compiled + "\n})", { filename }).runInThisContext()(module.exports, localRequire, module);
        return module.exports;
    }
    return load;
}

export function createHarness(options = {}) {
    const state = {
        user: { id: "user-1", email: "test@example.invalid" },
        authError: null,
        companies: [{ id: "company-1", name: "Test company" }],
        invoices: [{ id: "invoice-1", number: "R-001", customer: "Acme", amount: 100, due_date: "2026-12-01", status: "unpaid", created_at: "2026-12-01T10:00:00Z" }],
        balances: [],
        cap: 1000,
        errors: {},
        mutationRows: [{ id: "invoice-1" }],
        signOutError: null,
        bankPayments: [{ amount: 100 }],
        bankResult: { inserted: 1, matched: 1 },
        ...options,
    };
    const calls = [];
    let bankReads = 0;
    function query(name) {
        const filters = [];
        const orders = [];
        let from = 0;
        let to = Infinity;
        let single = false;
        let mutation = false;
        return {
            select() { return this; },
            eq(key, value) { filters.push([key, value]); return this; },
            order(key, { ascending = true } = {}) { orders.push([key, ascending]); return this; },
            range(start, end) { from = start; to = end; return this; },
            maybeSingle() { single = true; return this; },
            update() { mutation = true; return this; },
            delete() { mutation = true; return this; },
            insert() { mutation = true; return this; },
            then(resolve, reject) {
                calls.push({ name, from, to, filters, orders, mutation });
                if (state.errors[name]) return Promise.resolve({ data: null, error: state.errors[name], count: null }).then(resolve, reject);
                if (mutation) return Promise.resolve({ data: state.mutationRows, error: null, count: null }).then(resolve, reject);
                let values = [...state[name]];
                values.sort((a, b) => {
                    for (const [key, ascending] of orders) {
                        if (a[key] !== b[key]) return (a[key] < b[key] ? -1 : 1) * (ascending ? 1 : -1);
                    }
                    return 0;
                });
                const count = values.length;
                const data = single ? values[0] || null : values.slice(from, Math.min(to + 1, from + state.cap));
                return Promise.resolve({ data, error: null, count }).then(resolve, reject);
            },
        };
    }
    const redirect = target => { const error = new Error("Redirect"); error.target = target; throw error; };
    const db = {
        auth: {
            getUser: async () => ({ data: { user: state.user }, error: state.authError }),
            signOut: async () => ({ error: state.signOutError }),
        },
        from: query,
        rpc: name => name === "invoice_payment_totals" ? query("balances") : Promise.resolve({ data: state.bankResult, error: null }),
    };
    const load = compiler({
        "next/navigation": { redirect },
        "next/cache": { revalidatePath() {} },
        "@/lib/supabase": { getDb: async () => db },
        "@/lib/invoices": { validStatus: status => ["unpaid", "partial", "paid"].includes(status) },
        "@/lib/bank": { readBankStatement: async () => { bankReads++; return state.bankPayments; } },
    });
    return { load, state, calls, bankReads: () => bankReads };
}

