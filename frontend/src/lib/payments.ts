import { findColumnIndex, parseAmount } from "./accessories";
import type { WorkbookPreview } from "./workbook";

// Header matching goes through normalizeModelKey, which flattens the
// register's embedded newline in "Down \nPayment".
export const DOWN_PAYMENT_HEADERS = ["Down Payment"];
export const OUTSTANDING_HEADERS = ["Outstanding"];
export const REMARKS_HEADERS = ["Remarks", "Remark"];
const INVOICE_NUMBER_HEADERS = ["Invoice No.", "Invoice Number"];
const INVOICE_DATE_HEADERS = ["Invoice Date"];

export type PaymentFields = {
  downPayment: string;
  outstanding: string;
  remark: string;
};

export type SaleRow = {
  rowNumber: number;
  customer: string;
  model: string;
  invoiceNumber: string;
  invoiceDate: string;
  /** What the workbook already holds, as editable text. */
  existing: PaymentFields;
};

/** Only the fields the user has touched; everything else falls back to `existing`. */
export type PaymentEdits = Record<number, Partial<PaymentFields>>;

export type PaymentEntry = {
  rowNumber: number;
  downPayment: number;
  outstanding?: number;
  remark?: string;
};

export type SaleIssues = Partial<Record<keyof PaymentFields, string>>;

/**
 * empty    – nothing entered; the sale is skipped and its cells stay as they are
 * complete – valid and will be written
 * error    – something needs fixing before the form can be written
 */
export type SaleStatus = "empty" | "complete" | "error";

export type SaleEvaluation = {
  status: SaleStatus;
  issues: SaleIssues;
  hasOutstanding: boolean;
  entry: PaymentEntry | null;
};

function cellText(cell: unknown): string {
  return cell === null || cell === undefined ? "" : String(cell).trim();
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The browser preview already holds Excel's formatted text, but a preview sent
 * back by the server carries ISO dates ("2026-10-03 00:00:00"), so tidy those.
 */
export function formatInvoiceDate(text: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]|$)/.exec(text);
  if (!iso) {
    return text;
  }
  const [, year, month, day] = iso;
  return `${Number(day)} ${MONTHS[Number(month) - 1] ?? month} ${year}`;
}

/** One row per sale in the working file; row numbers are sheet rows (index + 2). */
export function buildSaleRows(preview: WorkbookPreview | null): SaleRow[] {
  if (!preview) {
    return [];
  }

  const column = (names: string[]) => findColumnIndex(preview.headerRow, names);
  const customerColumn = column(["Contact Name"]);
  const modelColumn = column(["Model Name"]);
  const downPaymentColumn = column(DOWN_PAYMENT_HEADERS);
  const outstandingColumn = column(OUTSTANDING_HEADERS);
  const remarkColumn = column(REMARKS_HEADERS);
  const invoiceNumberColumn = column(INVOICE_NUMBER_HEADERS);
  const invoiceDateColumn = column(INVOICE_DATE_HEADERS);
  const read = (row: unknown[], index: number) =>
    index === -1 ? "" : cellText(row[index]);

  return preview.rows.map((row, index) => ({
    rowNumber: index + 2,
    customer: read(row, customerColumn),
    model: read(row, modelColumn),
    invoiceNumber: read(row, invoiceNumberColumn),
    invoiceDate: formatInvoiceDate(read(row, invoiceDateColumn)),
    existing: {
      downPayment: read(row, downPaymentColumn),
      outstanding: read(row, outstandingColumn),
      remark: read(row, remarkColumn),
    },
  }));
}

/** True when the workbook has all three target columns. */
export function hasPaymentColumns(preview: WorkbookPreview | null): boolean {
  if (!preview) {
    return false;
  }
  return [DOWN_PAYMENT_HEADERS, OUTSTANDING_HEADERS, REMARKS_HEADERS].every(
    (names) => findColumnIndex(preview.headerRow, names) !== -1,
  );
}

export function fieldsFor(sale: SaleRow, edits: PaymentEdits): PaymentFields {
  return { ...sale.existing, ...edits[sale.rowNumber] };
}

/**
 * Apply the stage's rules to one sale. Mirrors resolve_payment_writes in
 * dealerops/domain/payments.py so the server never disagrees.
 */
export function evaluateSale(
  sale: SaleRow,
  edits: PaymentEdits,
): SaleEvaluation {
  const fields = fieldsFor(sale, edits);
  const downPayment = parseAmount(fields.downPayment);
  const outstanding = parseAmount(fields.outstanding);
  const remark = fields.remark.trim();
  const issues: SaleIssues = {};

  if (Number.isNaN(downPayment)) {
    issues.downPayment = "Enter a valid amount";
  }
  if (Number.isNaN(outstanding)) {
    issues.outstanding = "Enter a valid amount";
  }

  const hasOutstanding =
    outstanding !== null && !Number.isNaN(outstanding) && outstanding > 0;
  if (hasOutstanding && remark === "") {
    issues.remark = "Required while money is outstanding";
  }

  if (downPayment === null && outstanding === null) {
    return { status: "empty", issues, hasOutstanding, entry: null };
  }
  if (downPayment === null) {
    issues.downPayment = "Enter the down payment";
  }

  if (Object.keys(issues).length > 0 || downPayment === null) {
    return { status: "error", issues, hasOutstanding, entry: null };
  }

  const entry: PaymentEntry = { rowNumber: sale.rowNumber, downPayment };
  if (outstanding !== null) {
    entry.outstanding = outstanding;
    if (hasOutstanding) {
      entry.remark = remark;
    }
  }
  return { status: "complete", issues, hasOutstanding, entry };
}

export type PaymentsSummary = {
  total: number;
  complete: number;
  errors: number;
  entries: PaymentEntry[];
};

export function summarizePayments(
  sales: SaleRow[],
  edits: PaymentEdits,
): PaymentsSummary {
  const summary: PaymentsSummary = {
    total: sales.length,
    complete: 0,
    errors: 0,
    entries: [],
  };

  sales.forEach((sale) => {
    const evaluation = evaluateSale(sale, edits);
    if (evaluation.status === "error") {
      summary.errors += 1;
    }
    if (evaluation.status === "complete" && evaluation.entry) {
      summary.complete += 1;
      summary.entries.push(evaluation.entry);
    }
  });

  return summary;
}
