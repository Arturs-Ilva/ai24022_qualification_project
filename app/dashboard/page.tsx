import { redirect } from "next/navigation";
import { getDb } from "@/lib/supabase";
import { addInvoice, changeStatus, createCompany, deleteInvoice, importCsv, importBankStatement, signOut } from "../actions";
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
        message?: string;
        q?: string;
        status?: string;
    }>;
}) {
    const db = await getDb();
    const { data: { user } } = await db.auth.getUser();
    if (!user)
        redirect("/");
    const p = await searchParams;
    const { data: companies } = await db.from("companies").select("id,name").eq("owner_id", user.id).order("created_at");
    const company = companies?.[0];
    let invoices: Invoice[] = [];
    if (company) {
        const { data } = await db.from("invoices").select("id,number,customer,amount,due_date,status")
            .eq("company_id", company.id).order("created_at", { ascending: false });
        invoices = data || [];
    }
    const total = invoices.reduce((sum, x) => sum + Number(x.amount), 0);
    const unpaid = invoices.filter(x => x.status !== "paid").reduce((sum, x) => sum + Number(x.amount), 0);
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
                    {company?.name || "Nav uzņēmuma"}
                </span>
            </header>
            {p.message && <div className="notice">
                {p.message}
            </div>}
            {!company ? <section className="panel">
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
                            {invoices.length}
                        </strong>
                    </div>
                    <div className="panel">
                        <small>Kopējā summa</small>
                        <strong>{total.toFixed(2)} €</strong>
                    </div>
                    <div className="panel">
                        <small>Neapmaksāto rēķinu kopējā summa</small>
                        <strong>{unpaid.toFixed(2)} €</strong>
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
                    <p>Importē Citadeles izrakstu CSV vai Excel (.xlsx) formātā. Maksājumi tiek salīdzināti ar rēķinu numuriem maksājuma mērķī.</p>
                    <form action={importBankStatement} className="row">
                        <input type="hidden" name="company_id" value={company.id} />
                        <input type="file" name="file" accept=".csv,.xlsx" required />
                        <button>Importēt un pārbaudīt apmaksu</button>
                    </form>
                    <small>Izraksta kolonnām jāietver datums un summa. Vēlamās papildu kolonnas: maksātājs, maksājuma mērķis, transakcijas ID.</small>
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
                    {!filtered.length && <p>Nav atrasts neviens rēķins.</p>}
                </section>
            </>}
        </main>
    </div>;
}
