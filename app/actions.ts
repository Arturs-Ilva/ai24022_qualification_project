"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/supabase";
import { parseAmount, parseCsv, validStatus } from "@/lib/invoices";
import { readBankStatement, invoiceNumberMatches } from "@/lib/bank";
function go(message: string): never {
    redirect("/dashboard?message=" + encodeURIComponent(message));
}
export async function signIn(form: FormData) {
    const db = await getDb();
    const email = String(form.get("email") || "");
    const password = String(form.get("password") || "");
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error)
        redirect("/?error=" + encodeURIComponent(error.message));
    redirect("/dashboard");
}
export async function signUp(form: FormData) {
    const db = await getDb();
    const email = String(form.get("email") || "");
    const password = String(form.get("password") || "");
    if (password.length < 8)
        redirect("/?error=Parolei jābūt vismaz 8 rakstzīmēm");
    const { error } = await db.auth.signUp({ email, password });
    if (error)
        redirect("/?error=" + encodeURIComponent(error.message));
    redirect("/?message=Konts izveidots. Ja nepieciešams, apstiprini e-pastu.");
}
export async function signOut() {
    const db = await getDb();
    await db.auth.signOut();
    redirect("/");
}
async function currentUser() {
    const db = await getDb();
    const { data: { user } } = await db.auth.getUser();
    if (!user)
        redirect("/");
    return { db, user };
}
export async function createCompany(form: FormData) {
    const { db, user } = await currentUser();
    const name = String(form.get("name") || "").trim();
    if (!name)
        go("Ievadi uzņēmuma nosaukumu.");
    const { error } = await db.from("companies").insert({ name, owner_id: user.id });
    if (error)
        go("Uzņēmumu neizdevās izveidot: " + error.message);
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function addInvoice(form: FormData) {
    const { db, user } = await currentUser();
    const companyId = String(form.get("company_id") || "");
    const number = String(form.get("number") || "").trim();
    const customer = String(form.get("customer") || "").trim();
    const due_date = String(form.get("due_date") || "");
    if (!number || !customer || !/^\d{4}-\d{2}-\d{2}$/.test(due_date))
        go("Aizpildi rēķina laukus.");
    let amount: number;
    try {
        amount = parseAmount(String(form.get("amount") || ""));
    }
    catch {
        go("Nepareiza summa.");
    }
    const { error } = await db.from("invoices").insert({
        company_id: companyId, owner_id: user.id, number, customer, amount, due_date, status: "unpaid",
    });
    if (error)
        go("Rēķinu neizdevās pievienot: " + error.message);
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function changeStatus(form: FormData) {
    const { db, user } = await currentUser();
    const id = String(form.get("id") || "");
    const status = String(form.get("status") || "");
    if (!validStatus(status))
        go("Nepareizs statuss.");
    const { error } = await db.from("invoices").update({ status }).eq("id", id).eq("owner_id", user.id);
    if (error)
        go("Statusu neizdevās saglabāt.");
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function deleteInvoice(form: FormData) {
    const { db, user } = await currentUser();
    const { error } = await db.from("invoices").delete().eq("id", String(form.get("id") || "")).eq("owner_id", user.id);
    if (error)
        go("Rēķinu neizdevās izdzēst.");
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function importCsv(form: FormData) {
    const { db, user } = await currentUser();
    const file = form.get("file");
    if (!(file instanceof File) || file.size > 1024 * 1024)
        go("Izvēlies CSV failu līdz 1 MB.");
    let rows;
    try {
        rows = parseCsv(await file.text());
    }
    catch (e) {
        go(e instanceof Error ? e.message : "Nepareizs CSV.");
    }
    if (rows.length > 200)
        go("Vienā reizē drīkst importēt līdz 200 rēķiniem.");
    if (!rows.length)
        go("CSV nav neviena rēķina.");
    const companyId = String(form.get("company_id") || "");
    const { error } = await db.from("invoices").insert(rows.map(row => ({
        ...row, company_id: companyId, owner_id: user.id,
    })));
    if (error)
        go("Imports neizdevās: " + error.message);
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function importBankStatement(form: FormData) {
    const { db, user } = await currentUser();
    const companyId = String(form.get("company_id") || "");
    const { data: company } = await db.from("companies").select("id").eq("id", companyId).eq("owner_id", user.id).single();
    if (!company)
        go("Uzņēmums nav atrasts.");
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0 || file.size > 5 * 1024 * 1024)
        go("Izvēlies CSV vai XLSX failu līdz 5 MB.");
    let payments;
    try {
        payments = await readBankStatement(file);
    }
    catch (error) {
        go(error instanceof Error ? error.message : "Failu neizdevās nolasīt.");
    }
    const { data: invoices, error: invoiceError } = await db.from("invoices")
        .select("id,number,amount,status").eq("company_id", companyId).eq("owner_id", user.id);
    if (invoiceError || !invoices)
        go("Neizdevās ielādēt rēķinus.");
    const { data: existing, error: paymentError } = await db.from("bank_payments")
        .select("fingerprint,invoice_id,amount").eq("company_id", companyId).eq("owner_id", user.id);
    if (paymentError?.code === "42P01" || paymentError?.code === "PGRST205") {
        go("Maksājumu tabula nav pieejama. Pārbaudi, vai datubāzē izpildīts bank-import.sql.");
    }
    if (paymentError || !existing)
        go("Neizdevās ielādēt maksājumus.");
    const known = new Set(existing.map(x => x.fingerprint));
    const newPayments = payments.filter(x => {
        if (known.has(x.fingerprint))
            return false;
        known.add(x.fingerprint);
        return true;
    });
    let matched = 0;
    const records = newPayments.map(payment => {
        const candidates = invoices.filter(invoice => invoiceNumberMatches(payment.purpose, invoice.number));
        const invoiceId = candidates.length === 1 ? candidates[0].id : null;
        if (invoiceId)
            matched++;
        return {
            company_id: companyId, owner_id: user.id, payment_date: payment.date,
            payer: payment.payer, purpose: payment.purpose, amount: payment.amount,
            reference: payment.reference, fingerprint: payment.fingerprint, invoice_id: invoiceId,
        };
    });
    if (records.length) {
        const { error } = await db.from("bank_payments").insert(records);
        if (error)
            go("Bankas izraksta imports neizdevās: " + error.message);
    }
    const totals = new Map<string, number>();
    for (const payment of [...existing, ...records]) {
        if (payment.invoice_id)
            totals.set(payment.invoice_id, (totals.get(payment.invoice_id) || 0) + Number(payment.amount));
    }
    for (const invoice of invoices) {
        if (!totals.has(invoice.id))
            continue;
        const paid = Math.round((totals.get(invoice.id) || 0) * 100) / 100;
        const status = paid >= Number(invoice.amount) ? "paid" : paid > 0 ? "partial" : "unpaid";
        if (invoice.status === "paid" || invoice.status === status)
            continue;
        const { error } = await db.from("invoices").update({ status }).eq("id", invoice.id).eq("owner_id", user.id).eq("status", invoice.status);
        if (error)
            go("Maksājumi importēti, bet neizdevās atjaunot visus statusus.");
    }
    revalidatePath("/dashboard");
    go(`Importēti ${records.length} maksājumi, piesaistīti ${matched} rēķiniem. ${payments.length - records.length} dublikāti izlaisti.`);
}
