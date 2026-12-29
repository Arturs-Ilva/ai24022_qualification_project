import { redirect } from "next/navigation";
import { getDb } from "@/lib/supabase";
import { addInvoice, changeStatus, createCompany, deleteInvoice, importCsv, importBankStatement, signOut } from "../actions";
import { firstParam, type QueryValue } from "../query-params";
import { loadAllRows } from "./load-rows";
type Invoice = {
    id: string;
    number: string;
    customer: string;
    amount: number;
    due_date: string;
    status: string;
};
export default async function Dashboard({ searchParams }: {
    searchParams: Promise<{
        message?: QueryValue;
        q?: QueryValue;
        status?: QueryValue;
    }>;
}) {
    const db = await getDb({ readOnlyCookies: true });
    const { data: { user } } = await db.auth.getUser();
    if (!user)
        redirect("/");
    const params = await searchParams;
    const p = { message: firstParam(params.message), q: firstParam(params.q), status: firstParam(params.status) };
    const { data: company, error: companyError } = await db.from("companies").select("id,name").eq("owner_id", user.id).maybeSingle();
    let invoices: Invoice[] = [];
    let balances: { invoice_id: string; paid: number }[] = [];
    let invoiceLoadError = false;
    let balanceError = false;
    if (company && !companyError) {
        const [invoiceResult, balanceResult] = await Promise.allSettled([
            loadAllRows<Invoice>((from, to) => db.from("invoices")
                .select("id,number,customer,amount,due_date,status", { count: "exact" })
                .eq("company_id", company.id).eq("owner_id", user.id)
                .order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to), row => row.id),
            loadAllRows<{ invoice_id: string; paid: number }>((from, to) => db.rpc("invoice_payment_totals", { target_company: company.id }, { count: "exact" })
                .order("invoice_id").range(from, to), row => row.invoice_id),
        ]);
        invoiceLoadError = invoiceResult.status === "rejected";
        balanceError = balanceResult.status === "rejected";
        if (invoiceResult.status === "fulfilled")
            invoices = invoiceResult.value;
        if (balanceResult.status === "fulfilled")
            balances = balanceResult.value;
    }
    const total = invoices.reduce((sum, x) => sum + Number(x.amount), 0);
    const totals = new Map<string, number>(balances.map(x => [x.invoice_id, Number(x.paid)]));
    const unpaid = invoices.reduce((sum, x) => sum + (totals.has(x.id)
        ? Math.max(0, Math.round(Number(x.amount) * 100) - Math.round(totals.get(x.id)! * 100))
        : x.status === "paid" ? 0 : Math.round(Number(x.amount) * 100)), 0) / 100;
    const filtered = invoices.filter(x => (!p.status || x.status === p.status) &&
        (!p.q || (x.number + " " + x.customer).toLowerCase().includes(p.q.toLowerCase())));
    return <div className="app">
        <aside className="sidebar">
            <div className="brand">Bill<span>Bay</span></div>
            <nav>
                <a href="/dashboard">Pārskats un rēķini</a>
            </nav>
            <form action={signOut}>
                <button className="secondary">Izrakstīties</button>
            </form>
        </aside>
        <main className="content">
            <header>
                <div>
                    <h1>Rēķinu pārvaldība</h1>
                    <p>
                        {user.email}
                    </p>
                </div>
                <span className="tag">
                    {companyError ? "Nav pieejams" : company?.name || "Nav uzņēmuma"}
                </span>
            </header>
            {companyError && <div className="notice">Neizdevās ielādēt uzņēmumu. Pārlādē lapu.</div>}
            {invoiceLoadError && <div className="notice">Neizdevās pilnībā ielādēt rēķinus. Pārlādē lapu.</div>}
            {balanceError && <div className="notice">Neizdevās pilnībā ielādēt maksājumu kopsummas. Pārlādē lapu.</div>}
            {p.message && <div className="notice">
                {p.message}
            </div>}
            {companyError ? null : !company ? <section className="panel">
                <h2>Izveido uzņēmumu</h2>
                <form action={createCompany} className="row">
                    <input name="name" placeholder="Uzņēmuma nosaukums" required />
                    <button>Izveidot</button>
                </form>
            </section> : <>
                <section className="stats">
                    <div className="panel">
                        <small>Rēķini kopā</small>
                        <strong>
                            {invoiceLoadError ? "Nav pieejams" : invoices.length}
                        </strong>
                    </div>
                    <div className="panel">
                        <small>Kopējā summa</small>
                        <strong>{invoiceLoadError ? "Nav pieejams" : `${total.toFixed(2)} €`}</strong>
                    </div>
                    <div className="panel">
                        <small>Neapmaksātais atlikums pēc pieejamajiem datiem</small>
                        <strong>{balanceError || invoiceLoadError ? "Nav pieejams" : `${unpaid.toFixed(2)} €`}</strong>
                    </div>
                </section>
                <section className="panel">
                    <h2>Pievienot rēķinu</h2>
                    <form action={addInvoice} className="formGrid">
                        <input type="hidden" name="company_id" value={company.id} />
                        <label>Rēķina numurs<input name="number" required /></label>
                        <label>Klients<input name="customer" required /></label>
                        <label>Summa (€)<input name="amount" type="number" step="0.01" min="0.01" required /></label>
                        <label>Apmaksas termiņš<input name="due_date" type="date" required /></label>
                        <button>Pievienot rēķinu</button>
                    </form>
                </section>
                <section className="panel">
                    <h2>CSV imports</h2>
                    <p>Kolonnas: number,customer,amount,due_date (datums YYYY-MM-DD).</p>
                    <form action={importCsv} className="row">
                        <input type="hidden" name="company_id" value={company.id} />
                        <input type="file" name="file" accept=".csv,text/csv" required />
                        <button>Importēt</button>
                    </form>
                </section>
                <section className="panel">
                    <h2>Bankas izraksta imports</h2>
                    <p>Importē EUR bankas darījumus CSV vai Excel (.xlsx) formātā. Maksājumi tiek salīdzināti ar rēķinu numuriem maksājuma mērķī.</p>
                    <form action={importBankStatement} className="row">
                        <input type="hidden" name="company_id" value={company.id} />
                        <input type="file" name="file" accept=".csv,.xlsx" required />
                        <button>Importēt un pārbaudīt apmaksu</button>
                    </form>
                    <small>Izraksta kolonnām jāietver datums un summa. Vēlamās papildu kolonnas: maksātājs, maksājuma mērķis, transakcijas ID. Ja valūta nav norādīta, summas tiek uzskatītas par EUR. Citas valūtas nav atbalstītas.</small>
                </section>
                <section className="panel">
                    <h2>Rēķini</h2>
                    <form method="get" className="row">
                        <input name="q" defaultValue={p.q || ""} placeholder="Meklēt pēc numura vai klienta" />
                        <select name="status" defaultValue={p.status || ""}>
                            <option value="">Visi statusi</option>
                            <option value="unpaid">Neapmaksāts</option>
                            <option value="partial">Daļēji apmaksāts</option>
                            <option value="paid">Apmaksāts</option>
                        </select>
                        <button className="secondary">Meklēt</button>
                    </form>
                    <div className="tableWrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Numurs</th>
                                    <th>Klients</th>
                                    <th>Summa</th>
                                    <th>Termiņš</th>
                                    <th>Statuss</th>
                                    <th></th>
                                </tr>
                            </thead>
                            <tbody>
                                {filtered.map(x => <tr key={x.id}>
                                    <td>
                                        {x.number}
                                    </td>
                                    <td>
                                        {x.customer}
                                    </td>
                                    <td>{Number(x.amount).toFixed(2)} €</td>
                                    <td>
                                        {x.due_date}
                                    </td>
                                    <td>
                                        <form action={changeStatus} className="inline">
                                            <input type="hidden" name="id" value={x.id} />
                                            <select name="status" defaultValue={x.status}>
                                                <option value="unpaid">Neapmaksāts</option>
                                                <option value="partial">Daļēji apmaksāts</option>
                                                <option value="paid">Apmaksāts</option>
                                            </select>
                                            <button className="small">Saglabāt</button>
                                        </form>
                                    </td>
                                    <td>
                                        <form action={deleteInvoice}>
                                            <input type="hidden" name="id" value={x.id} />
                                            <button className="small danger">Dzēst</button>
                                        </form>
                                    </td>
                                </tr>)}
                            </tbody>
                        </table>
                    </div>
                    {!invoiceLoadError && !filtered.length && <p>Nav atrasts neviens rēķins.</p>}
                </section>
            </>}
        </main>
    </div>;
}
