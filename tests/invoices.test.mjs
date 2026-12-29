import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount, parseCsv, validStatus } from "../lib/invoices.ts";
import { readBankStatement, invoiceNumberMatches } from "../lib/bank.ts";
import { readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
test("Summas pārbaude", () => {
    assert.equal(parseAmount("12,345"), 12.35);
    for (const value of ["0", "-1", "abc", "Infinity"])
        assert.throws(() => parseAmount(value));
});
test("Rēķinu CSV imports", async () => {
    const rows = parseCsv(await readFile(new URL("../sample-invoices.csv", import.meta.url), "utf8"));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].amount, 120.5);
    assert.equal(rows[0].status, "unpaid");
    assert.throws(() => parseCsv("invalid,header"));
    assert.throws(() => parseCsv("number,customer,amount,due_date\nR-1,Test,-5,2026-12-01"));
});
test("Rēķinu statusi", () => {
    for (const status of ["paid", "partial", "unpaid"])
        assert.equal(validStatus(status), true);
    assert.equal(validStatus("unknown"), false);
});
test("Rēķina numura atpazīšana", () => {
    assert.equal(invoiceNumberMatches("Apmaksa R-001", "r-001"), true);
    assert.equal(invoiceNumberMatches("Apmaksa R-0012", "R-001"), false);
    assert.equal(invoiceNumberMatches("R.1", "R.1"), true);
    assert.equal(invoiceNumberMatches("RX1", "R.1"), false);
});
test("Bankas CSV imports", async () => {
    const file = new File([await readFile(new URL("../sample-bank-statement.csv", import.meta.url))], "statement.csv");
    const rows = await readBankStatement(file);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].amount, 150);
    assert.equal(rows[0].fingerprint, (await readBankStatement(file))[0].fingerprint);
    await assert.rejects(readBankStatement(new File(["invalid"], "invalid.csv")));
});
test("Bankas XLSX imports", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Payments");
    sheet.addRow(["Date", "Amount", "Purpose"]);
    sheet.addRow([new Date("2026-11-20T00:00:00Z"), 150, "R-001"]);
    sheet.addRow([new Date("2026-11-21T00:00:00Z"), -10, "Outgoing"]);
    const rows = await readBankStatement(new File([await workbook.xlsx.writeBuffer()], "statement.xlsx"));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, 150);
    assert.equal(rows[0].date, "2026-11-20");
});
test("CSV quoted fields and calendar dates", () => {
    const [row] = parseCsv('number,customer,amount,due_date\nR-1,"SIA, ""Test""",10,2024-02-29');
    assert.equal(row.customer, 'SIA, "Test"');
    assert.throws(() => parseCsv('number,customer,amount,due_date\nR-1,Test,10,2026-02-30'));
    assert.throws(() => parseCsv('number,customer,amount,due_date\nR-1,"Test,10,2026-01-01'));
    assert.throws(() => parseAmount('0.001'));
});
test("Bank calendar date validation", async () => {
    const file = new File(['Date;Amount;Purpose\n2026-02-30;10;R-1\n29.02.2024;20;R-2'], 'dates.csv');
    const rows = await readBankStatement(file);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].date, '2024-02-29');
});
