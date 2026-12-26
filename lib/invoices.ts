export type InvoiceStatus = "unpaid" | "partial" | "paid";
export function validStatus(value: string): value is InvoiceStatus {
    return value === "unpaid" || value === "partial" || value === "paid";
}
export function parseAmount(value: string) {
    const amount = Number(value.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0)
        throw new Error("Summai jābūt lielākai par 0.");
    return Math.round(amount * 100) / 100;
}
export function parseCsv(text: string) {
    const lines = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    const separator = lines[0]?.includes(";") ? ";" : ",";
    const columns = lines[0]?.split(separator).map(x => x.trim().toLowerCase());
    if (columns.join("|") !== "number|customer|amount|due_date") {
        throw new Error("CSV kolonnām jābūt: number,customer,amount,due_date");
    }
    return lines.slice(1).filter(Boolean).map(line => {
        const [number, customer, amount, due_date] = line.split(separator).map(x => x.trim());
        if (!number || !customer || !/^\d{4}-\d{2}-\d{2}$/.test(due_date || "")) {
            throw new Error("CSV satur nederīgus datus.");
        }
        return { number, customer, amount: parseAmount(amount), due_date, status: "unpaid" as const };
    });
}
