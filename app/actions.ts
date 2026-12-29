"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getDb } from "@/lib/supabase";
import { parseAmount, parseCsv, validStatus, validDate } from "@/lib/invoices";
import { readBankStatement } from "@/lib/bank";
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
    const { error } = await db.auth.signOut();
    if (error)
        go("Neizdevās izrakstīties: " + error.message);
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
    if (!number || !customer || !validDate(due_date))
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
    const { data, error } = await db.from("invoices").update({ status }).eq("id", id).eq("owner_id", user.id).select("id");
    if (error)
        go("Statusu neizdevās saglabāt: " + error.message);
    if (!data?.length)
        go("Rēķins nav atrasts.");
    revalidatePath("/dashboard");
    redirect("/dashboard");
}
export async function deleteInvoice(form: FormData) {
    const { db, user } = await currentUser();
    const { data, error } = await db.from("invoices").delete().eq("id", String(form.get("id") || "")).eq("owner_id", user.id).select("id");
    if (error)
        go("Rēķinu neizdevās izdzēst.");
    if (!data?.length)
        go("Rēķins nav atrasts.");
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
    const { data: company, error: companyError } = await db.from("companies").select("id").eq("id", companyId).eq("owner_id", user.id).maybeSingle();
    if (companyError)
        go("Neizdevās ielādēt uzņēmumu.");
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
    const { data, error } = await db.rpc("import_bank_payments", { target_company: companyId, entries: payments });
    if (error || !data)
        go("Bankas izraksta imports neizdevās: " + (error?.message || "Nav rezultāta"));
    revalidatePath("/dashboard");
    go(`Importēti ${data.inserted} maksājumi, rēķiniem piesaistīti ${data.matched} maksājumi. ${payments.length - data.inserted} dublikāti izlaisti.`);
}
