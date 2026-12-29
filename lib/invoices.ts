export type InvoiceStatus = "unpaid" | "partial" | "paid";
export function validStatus(value: string): value is InvoiceStatus {
    return value === "unpaid" || value === "partial" || value === "paid";
}
export function parseAmount(value: string) {
    const match = value.trim().match(/^\+?(\d*)(?:[.,](\d*))?$/);
    if (!match || !(match[1] || match[2]))
        throw new Error("Norādi derīgu decimālu summu.");
    const whole = match[1].replace(/^0+/, "") || "0";
    const fraction = match[2] || "";
    if (whole.length > 10)
        throw new Error("Summa pārsniedz 9999999999,99.");
    const integer = Number(whole);
    const hundredths = Number((fraction + "00").slice(0, 2));
    if (integer === 9999999999 && hundredths === 99 && /[1-9]/.test(fraction.slice(2)))
        throw new Error("Summa pārsniedz 9999999999,99.");
    const cents = integer * 100 + hundredths + (fraction.length > 2 && fraction[2] >= "5" ? 1 : 0);
    if (cents < 1)
        throw new Error("Summai jābūt lielākai par 0.");
    if (cents > 999999999999)
        throw new Error("Summa pārsniedz 9999999999,99.");
    return cents / 100;
}
export function validDate(value: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export function parseCsv(text: string) {
    const source = text.replace(/^\uFEFF/, "").trim();
    const separator = source.split(/\r?\n/, 1)[0].includes(";") ? ";" : ",";
    const rows: string[][] = [];
    let row: string[] = [], cell = "", quoted = false, closed = false;
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (quoted) {
            if (ch === '"' && source[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') { quoted = false; closed = true; }
            else cell += ch;
        } else if (ch === separator || ch === "\n" || ch === "\r") {
            row.push(cell.trim()); cell = ""; closed = false;
            if (ch !== separator) {
                if (ch === "\r" && source[i + 1] === "\n") i++;
                if (row.some(Boolean)) rows.push(row);
                row = [];
            }
        } else if (ch === '"' && !cell.trim() && !closed) { cell = ""; quoted = true; }
        else if (closed && !/\s/.test(ch) || ch === '"') throw new Error("Nederīgas CSV pēdiņas.");
        else cell += ch;
    }
    if (quoted) throw new Error("CSV failā nav aizvērtas pēdiņas.");
    row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
    if (rows.shift()?.map(x => x.toLowerCase()).join("|") !== "number|customer|amount|due_date")
        throw new Error("CSV kolonnām jābūt: number,customer,amount,due_date");
    return rows.map(row => {
        const [number, customer, amount, due_date] = row;
        if (row.length !== 4 || !number || !customer || !validDate(due_date))
            throw new Error("CSV satur nederīgus datus.");
        return { number, customer, amount: parseAmount(amount), due_date, status: "unpaid" as const };
    });
}
