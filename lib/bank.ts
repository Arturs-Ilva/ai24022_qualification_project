import ExcelJS from "exceljs";
import { createHash } from "node:crypto";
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
function csvRows(text: string): string[][] {
    const rows: string[][] = [];
    const first = text.split(/\r?\n/, 1)[0] || "";
    const sep = [";", ",", "\t"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    let row: string[] = [], cell = "", quoted = false;
    const source = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '"') {
            if (quoted && source[i + 1] === '"') {
                cell += '"';
                i++;
            }
            else
                quoted = !quoted;
        }
        else if (ch === sep && !quoted) {
            row.push(cell.trim());
            cell = "";
        }
        else if ((ch === "\n" || ch === "\r") && !quoted) {
            if (ch === "\r" && source[i + 1] === "\n")
                i++;
            row.push(cell.trim());
            if (row.some(Boolean))
                rows.push(row);
            row = [];
            cell = "";
        }
        else
            cell += ch;
    }
    if (quoted)
        throw new Error("CSV failā nav aizvērtas pēdiņas.");
    row.push(cell.trim());
    if (row.some(Boolean))
        rows.push(row);
    return rows;
}
function money(value: string) {
    const normalized = value.replace(/\s/g, "").replace(/€/g, "").replace(/,(?=\d{1,2}$)/, ".");
    const amount = Number(normalized);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : NaN;
}
function dateValue(value: string) {
    const v = value.trim();
    let match = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match)
        return `${match[1]}-${match[2]}-${match[3]}`;
    match = v.match(/^(\d{2})[.\/](\d{2})[.\/](\d{4})/);
    if (match)
        return `${match[3]}-${match[2]}-${match[1]}`;
    const d = new Date(v);
    if (!Number.isNaN(d.getTime()))
        return d.toISOString().slice(0, 10);
    return "";
}
function column(headers: string[], names: string[]) {
    return headers.findIndex(h => names.some(name => h === normalize(name) || h.includes(normalize(name))));
}
export async function readBankStatement(file: File): Promise<BankPayment[]> {
    const ext = file.name.toLowerCase().split(".").pop();
    let rows: string[][];
    if (ext === "csv") {
        rows = csvRows(await file.text());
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
    const dateNames = ["datums", "date", "maksajuma datums", "darijuma datums"];
    const amountNames = ["summa", "amount", "summa eur", "darijuma summa"];
    let headerAt = -1;
    for (let i = 0; i < Math.min(rows.length, 20); i++) {
        const headers = rows[i].map(normalize);
        if (column(headers, dateNames) >= 0 && column(headers, amountNames) >= 0) {
            headerAt = i;
            break;
        }
    }
    if (headerAt < 0)
        throw new Error("Failā nav atrastas nepieciešamās datuma un summas kolonnas.");
    const headers = rows[headerAt].map(normalize);
    const dateCol = column(headers, dateNames);
    const amountCol = column(headers, amountNames);
    const payerCol = column(headers, ["maksatajs", "partneris", "darijuma partneris", "nosaukums", "payer", "counterparty", "sender"]);
    const purposeCol = column(headers, ["maksajuma merkis", "merkis", "apraksts", "details", "purpose", "description"]);
    const refCol = column(headers, ["transakcijas id", "darijuma id", "references numurs", "reference", "transaction id"]);
    const result: BankPayment[] = [];
    for (const row of rows.slice(headerAt + 1)) {
        const date = dateValue(row[dateCol] || "");
        const amount = money(row[amountCol] || "");
        if (!date || !Number.isFinite(amount) || amount <= 0)
            continue;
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
