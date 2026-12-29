import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { parseAmount, parseCsv } from "../lib/invoices.ts";
import { readBankStatement } from "../lib/bank.ts";

const csv = text => new File([text], "statement.csv");

test("Decimal half-cent values round consistently without binary multiplication", () => {
    for (const [input, expected] of [["1.005", 1.01], ["1.015", 1.02], ["1.255", 1.26], ["0.145", 0.15], ["12,345", 12.35], ["0.005", 0.01]])
        assert.equal(parseAmount(input), expected);
    assert.equal(parseCsv("number,customer,amount,due_date\nR-1,Example,1.005,2026-12-01")[0].amount, 1.01);
});

test("Amounts respect decimal syntax and the numeric database bounds", () => {
    assert.equal(parseAmount("9999999999.99"), 9999999999.99);
    assert.equal(parseAmount("0001,255"), 1.26);
    for (const input of ["", ".", "1e2", "0x10", "1,234.50", "0.004999", "9999999999.991", "10000000000", "-1", "Infinity"])
        assert.throws(() => parseAmount(input));
});

test("Bank import shares exact decimal rounding for dot and comma amounts", async () => {
    const rows = await readBankStatement(csv("Date;Amount;Purpose\n2026-12-01;1.005;R-1\n2026-12-02;1,255;R-2"));
    assert.deepEqual(rows.map(row => row.amount), [1.01, 1.26]);
});

test("A title or empty first line does not change comma delimiter detection", async () => {
    for (const prefix of ["Bank statement\n", "\n", "\uFEFF\nBank statement\n"])
        assert.equal((await readBankStatement(csv(prefix + "Date,Amount,Purpose\n2026-12-01,10,R-1")))[0].amount, 10);
});

test("All supported CSV separators are identified from the real header", async () => {
    for (const separator of [",", ";", "\t"]) {
        const text = "Statement, with; a title\n" + ["Date", "Amount", "Purpose"].join(separator) + "\n" + ["2026-12-01", "10", '"R-1, note; with tabs\t and ""quotes"""'].join(separator);
        const [row] = await readBankStatement(csv(text));
        assert.equal(row.purpose, 'R-1, note; with tabs\t and "quotes"');
    }
});

test("CSV quoted newlines and escaped quotes survive header selection", async () => {
    const [row] = await readBankStatement(csv('Statement\n"Date","Amount","Purpose"\n2026-12-01,10,"R-1\nInvoice ""one"""'));
    assert.equal(row.purpose, 'R-1\nInvoice "one"');
    await assert.rejects(readBankStatement(csv('Date,Amount,Purpose\n2026-12-01,10,"unfinished')));
});

test("Exact Amount is chosen instead of Amount before fee", async () => {
    const [row] = await readBankStatement(csv("Date;Amount before fee;Amount;Purpose\n2026-12-01;100;98;R-1"));
    assert.equal(row.amount, 98);
});

test("Duplicate or ambiguous recognised columns are rejected", async () => {
    for (const header of ["Date;Amount;Amount;Purpose", "Date;Amount;Summa;Purpose", "Date;Datums;Amount;Purpose"])
        await assert.rejects(readBankStatement(csv(header + "\n2026-12-01;10;20;R-1")), /viennozīmīga/);
});

test("Unrecognised partial amount labels cannot silently supply an amount", async () => {
    await assert.rejects(readBankStatement(csv("Date;Amount before fee;Purpose\n2026-12-01;100;R-1")));
});

test("Non-EUR or missing declared currencies reject the full bank input", async () => {
    for (const currency of ["USD", "GBP", ""]) {
        const text = "Date;Amount;Currency;Purpose\n2026-12-01;10;EUR;R-1\n2026-12-02;100;" + currency + ";R-2";
        await assert.rejects(readBankStatement(csv(text)), /tikai EUR/);
    }
});

test("EUR currency aliases and documented currency-free input are supported", async () => {
    for (const currency of ["EUR", "eur", "€"])
        assert.equal((await readBankStatement(csv("Date;Amount;Valūta;Purpose\n2026-12-01;1 234,56;" + currency + ";R-1")))[0].amount, 1234.56);
    assert.equal((await readBankStatement(csv("Date;Amount (EUR);Purpose\n2026-12-01;10;R-1")))[0].amount, 10);
});

test("XLSX uses the same exact-column, rounding and currency checks", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Payments");
    sheet.addRow(["Bank statement"]);
    sheet.addRow(["Date", "Amount before fee", "Amount", "Currency", "Purpose"]);
    sheet.addRow([new Date("2026-12-01T00:00:00Z"), 100, 1.005, "EUR", "R-1"]);
    const file = async () => new File([await workbook.xlsx.writeBuffer()], "statement.xlsx");
    assert.equal((await readBankStatement(await file()))[0].amount, 1.01);
    sheet.addRow([new Date("2026-12-02T00:00:00Z"), 100, 98, "USD", "R-2"]);
    await assert.rejects(readBankStatement(await file()), /tikai EUR/);
});
