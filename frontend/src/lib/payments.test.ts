import { describe, expect, it } from "vitest";

import {
  buildSaleRows,
  evaluateSale,
  formatInvoiceDate,
  hasPaymentColumns,
  summarizePayments,
} from "./payments";
import type { SaleRow } from "./payments";
import type { WorkbookPreview } from "./workbook";

const preview: WorkbookPreview = {
  fileName: "sales.xlsx",
  sheetTitle: "Vehicle Sales Register",
  headerRow: ["Contact Name", "Model Name", "Down \nPayment", "Outstanding", "Remarks"],
  rows: [
    ["Ramesh Kumar", "Splendor Plus", "", "", ""],
    ["Suresh Sharma", "Passion Pro", 50000, 1200, "Cheque pending"],
  ],
};

const blankSale: SaleRow = {
  rowNumber: 2,
  customer: "Ramesh Kumar",
  model: "Splendor Plus",
  invoiceNumber: "",
  invoiceDate: "",
  existing: { downPayment: "", outstanding: "", remark: "" },
};

describe("buildSaleRows", () => {
  it("reads one row per sale with sheet row numbers and existing values", () => {
    const sales = buildSaleRows(preview);
    expect(sales.map((sale) => sale.rowNumber)).toEqual([2, 3]);
    expect(sales[0]).toMatchObject({ customer: "Ramesh Kumar", model: "Splendor Plus" });
    expect(sales[1].existing).toEqual({
      downPayment: "50000",
      outstanding: "1200",
      remark: "Cheque pending",
    });
  });

  it("reads the invoice number and date when the register has them", () => {
    const sales = buildSaleRows({
      ...preview,
      headerRow: ["Invoice Date", "Invoice No.", ...preview.headerRow],
      rows: [["2026-10-03 00:00:00", "INV-101", "Ramesh Kumar", "Splendor Plus", "", "", ""]],
    });
    expect(sales[0]).toMatchObject({ invoiceNumber: "INV-101", invoiceDate: "3 Oct 2026" });
    expect(buildSaleRows(preview)[0]).toMatchObject({ invoiceNumber: "", invoiceDate: "" });
  });

  it("returns nothing without a preview and matches the newline header", () => {
    expect(buildSaleRows(null)).toEqual([]);
    expect(hasPaymentColumns(preview)).toBe(true);
    expect(hasPaymentColumns({ ...preview, headerRow: ["Contact Name"] })).toBe(false);
  });
});

describe("formatInvoiceDate", () => {
  it("tidies ISO dates and leaves Excel's formatted text alone", () => {
    expect(formatInvoiceDate("2026-10-03")).toBe("3 Oct 2026");
    expect(formatInvoiceDate("3 October 2026")).toBe("3 October 2026");
    expect(formatInvoiceDate("")).toBe("");
  });
});

describe("evaluateSale", () => {
  it("skips a sale with nothing entered", () => {
    expect(evaluateSale(blankSale, {})).toMatchObject({ status: "empty", entry: null });
  });

  it("completes a sale with only a down payment", () => {
    const result = evaluateSale(blankSale, { 2: { downPayment: "60,000" } });
    expect(result.status).toBe("complete");
    expect(result.entry).toEqual({ rowNumber: 2, downPayment: 60000 });
  });

  it("requires a remark whenever money is outstanding", () => {
    const edits = { 2: { downPayment: "1000", outstanding: "500" } };
    const missing = evaluateSale(blankSale, edits);
    expect(missing.status).toBe("error");
    expect(missing.issues.remark).toBeTruthy();

    const filled = evaluateSale(blankSale, { 2: { ...edits[2], remark: " cheque " } });
    expect(filled.entry).toEqual({
      rowNumber: 2,
      downPayment: 1000,
      outstanding: 500,
      remark: "cheque",
    });
  });

  it("writes a zero outstanding without a remark", () => {
    const result = evaluateSale(blankSale, {
      2: { downPayment: "1000", outstanding: "0", remark: "stale" },
    });
    expect(result.entry).toEqual({ rowNumber: 2, downPayment: 1000, outstanding: 0 });
  });

  it("flags junk, negatives and an outstanding balance with no down payment", () => {
    expect(evaluateSale(blankSale, { 2: { downPayment: "abc" } }).issues.downPayment)
      .toBeTruthy();
    expect(evaluateSale(blankSale, { 2: { downPayment: "-5" } }).status).toBe("error");
    const orphan = evaluateSale(blankSale, {
      2: { outstanding: "10", remark: "x" },
    });
    expect(orphan.status).toBe("error");
    expect(orphan.issues.downPayment).toBeTruthy();
  });
});

describe("summarizePayments", () => {
  it("counts complete and error sales and collects entries", () => {
    const sales = buildSaleRows(preview);
    const summary = summarizePayments(sales, {
      2: { downPayment: "1000", outstanding: "50" },
    });
    expect(summary).toMatchObject({ total: 2, complete: 1, errors: 1 });
    expect(summary.entries.map((entry) => entry.rowNumber)).toEqual([3]);
  });
});
