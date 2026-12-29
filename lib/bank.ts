import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
import { parseAmount } from "./invoices.ts";
export type BankPayment = {
    date: string;
    payer: string;
    purpose: string;
    amount: number;
    reference: string;
    fingerprint: string;
};
function clean(value: unknown) {
    if (value && typeof value === "object" && "text" in value)
        return String(value.text ?? "").trim();
    if (value && typeof value === "object" && "result" in value)
        return clean(value.result);
    return String(value ?? "").trim();
}
function normalize(value: string) {
    return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
}
const dateNames = ["datums", "date", "maksajuma datums", "darijuma datums"];
const amountNames = ["summa", "amount", "summa eur", "amount eur", "darijuma summa"];
function csvRows(text: string, sep: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], cell = "", quoted = false, closed = false;
    const source = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted) {
            if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') { quoted = false; closed = true; }
            else cell += ch;
        } else if (ch === sep || ch === "\n" || ch === "\r") {
            row.push(cell.trim()); cell = ""; closed = false;
            if (ch !== sep) {
                if (ch === "\r" && source[i + 1] === "\n") i++;
                if (row.some(Boolean)) rows.push(row);
                row = [];
            }
        } else if (ch === '"' && !cell.trim() && !closed) { cell = ""; quoted = true; }
        else if (closed && !/\s/.test(ch) || ch === '"') throw new Error("Nederīgas CSV pēdiņas.");
        else cell += ch;
    }
    if (quoted)
        throw new Error("CSV failā nav aizvērtas pēdiņas.");
    row.push(cell.trim());
    if (row.some(Boolean))
        rows.push(row);
    return rows;
}
function money(value: string) {
    try { return parseAmount(value.replace(/\s/g, "").replace(/€/g, "")); }
    catch { return NaN; }
}
function dateValue(value: string) {
    const v = value.trim();
    const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
    const local = v.match(/^(\d{2})[.\/](\d{2})[.\/](\d{4})(?:$| )/);
    const date = iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : local ? `${local[3]}-${local[2]}-${local[1]}` : "";
    if (!date || date.startsWith("0000")) return "";
    const d = new Date(date + "T00:00:00Z");
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === date ? date : "";
}
function column(headers: string[], names: string[]) {
    const matches = headers.flatMap((header, index) => names.some(name => header === normalize(name)) ? [index] : []);
    if (matches.length > 1)
        throw new Error(`Kolonna nav viennozīmīga: ${names[0]}.`);
    return matches[0] ?? -1;
}
function headerIndex(rows: string[][]) {
    return rows.slice(0, 20).findIndex(row => {
        const headers = row.map(normalize);
        return dateNames.some(name => headers.includes(normalize(name))) && amountNames.some(name => headers.includes(normalize(name)));
    });
}
function parseBankCsv(text: string) {
    const candidates: string[][][] = [];
    for (const separator of [";", ",", "\t"]) {
        try {
            const rows = csvRows(text, separator);
            if (headerIndex(rows) >= 0) candidates.push(rows);
        } catch { continue; }
    }
    if (candidates.length > 1)
        throw new Error("CSV atdalītāju nevar noteikt viennozīmīgi.");
    if (!candidates.length)
        throw new Error("Pārbaudi CSV pēdiņas un datuma un summas kolonnu nosaukumus.");
    return candidates[0];
}
export async function readBankStatement(file: File): Promise<BankPayment[]> {
    const ext = file.name.toLowerCase().split(".").pop();
    let rows: string[][];
    if (ext === "csv") {
        rows = parseBankCsv(await file.text());
    }
    else if (ext === "xlsx") {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
        const sheet = workbook.worksheets[0];
        if (!sheet)
            throw new Error("Excel fails ir tukšs.");
        rows = [];
        sheet.eachRow(row => rows.push(Array.from({ length: row.cellCount }, (_, i) => {
            const cell = row.getCell(i + 1);
            return cell.value instanceof Date ? cell.value.toISOString().slice(0, 10) : clean(cell.value);
        })));
    }
    else
        throw new Error("Izvēlies CSV vai XLSX failu.");
    const headerAt = headerIndex(rows);
    if (headerAt < 0)
        throw new Error("Failā nav atrastas nepieciešamās datuma un summas kolonnas.");
    const headers = rows[headerAt].map(normalize);
    const dateCol = column(headers, dateNames);
    const amountCol = column(headers, amountNames);
    const payerCol = column(headers, ["maksatajs", "partneris", "darijuma partneris", "nosaukums", "payer", "counterparty", "sender"]);
    const purposeCol = column(headers, ["maksajuma merkis", "merkis", "apraksts", "details", "purpose", "description"]);
    const refCol = column(headers, ["transakcijas id", "darijuma id", "references numurs", "reference", "transaction id"]);
    const currencyCol = column(headers, ["valuta", "valutas kods", "currency", "currency code", "ccy"]);
    const result: BankPayment[] = [];
    for (const row of rows.slice(headerAt + 1)) {
        const date = dateValue(row[dateCol] || "");
        const amount = money(row[amountCol] || "");
        if (!date || !Number.isFinite(amount) || amount <= 0)
            continue;
        if (currencyCol >= 0 && !/^(?:EUR|€)$/i.test((row[currencyCol] || "").trim()))
            throw new Error("Var importēt tikai EUR maksājumus. Pārbaudi valūtas kolonnu.");
        const payer = payerCol >= 0 ? row[payerCol] || "" : "";
        const purpose = purposeCol >= 0 ? row[purposeCol] || "" : "";
        const reference = refCol >= 0 ? row[refCol] || "" : "";
        const fingerprint = createHash("sha256").update([date, amount.toFixed(2), payer.trim().toLowerCase(), purpose.trim().toLowerCase(), reference.trim().toLowerCase()].join("|")).digest("hex");
        result.push({ date, amount, payer, purpose, reference, fingerprint });
    }
    if (!result.length)
        throw new Error("Neatradu ienākošus maksājumus.");
    if (result.length > 1000)
        throw new Error("Vienā reizē var importēt līdz 1000 maksājumiem.");
    return result;
}
export function invoiceNumberMatches(purpose: string, number: string) {
    const n = number.trim().toLowerCase();
    if (!n)
        return false;
    const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(purpose.toLowerCase());
}
