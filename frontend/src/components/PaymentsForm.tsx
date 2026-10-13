import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { formatAmount, parseAmount } from "../lib/accessories";
import { evaluateSale, fieldsFor, summarizePayments } from "../lib/payments";
import type {
  PaymentEdits,
  PaymentFields,
  SaleEvaluation,
  SaleRow,
} from "../lib/payments";
import { AlertIcon, ArrowRightIcon, CheckIcon } from "./icons";

type PaymentsFormProps = {
  sales: SaleRow[];
  edits: PaymentEdits;
  /** Rows ticked "Verified in cashbook" — on screen only, never written. */
  cashbookVerified: Set<number>;
  isApplying: boolean;
  error: string | null;
  onFieldChange: (
    rowNumber: number,
    field: keyof PaymentFields,
    value: string,
  ) => void;
  onCashbookChange: (rowNumber: number, verified: boolean) => void;
  onApply: () => void;
};

type Filter = "all" | "incomplete" | "outstanding";

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "all", label: "All" },
  { id: "incomplete", label: "Incomplete" },
  { id: "outstanding", label: "Has outstanding" },
];

function matchesFilter(filter: Filter, evaluation: SaleEvaluation): boolean {
  if (filter === "incomplete") {
    return evaluation.status !== "complete";
  }
  if (filter === "outstanding") {
    return evaluation.hasOutstanding;
  }
  return true;
}

const STATUS_LABELS = {
  complete: "Complete",
  empty: "Incomplete",
  error: "Needs attention",
} as const;

export function PaymentsForm({
  sales,
  edits,
  cashbookVerified,
  isApplying,
  error,
  onFieldChange,
  onCashbookChange,
  onApply,
}: PaymentsFormProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // Which rows a tab shows is decided when the tab is picked, not on every
  // keystroke — otherwise typing the first digit of a down payment marks the
  // sale complete and pulls it off the Incomplete tab mid-entry.
  const [filterRows, setFilterRows] = useState<Set<number> | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const evaluations = useMemo(
    () => sales.map((sale) => evaluateSale(sale, edits)),
    [sales, edits],
  );
  const summary = useMemo(() => summarizePayments(sales, edits), [sales, edits]);
  const totalDownPayment = summary.entries.reduce(
    (total, entry) => total + entry.downPayment,
    0,
  );
  const totalOutstanding = summary.entries.reduce(
    (total, entry) => total + (entry.outstanding ?? 0),
    0,
  );

  if (sales.length === 0) {
    return (
      <p className="empty-grid">
        This workbook has no sales rows, so there is nothing to record yet.
      </p>
    );
  }

  const needle = query.trim().toLowerCase();
  const visible = sales
    .map((sale, index) => ({ sale, evaluation: evaluations[index] }))
    .filter(({ sale }) => {
      if (filterRows && !filterRows.has(sale.rowNumber)) {
        return false;
      }
      if (!needle) {
        return true;
      }
      return `${sale.rowNumber} ${sale.customer} ${sale.model}`
        .toLowerCase()
        .includes(needle);
    });

  function selectFilter(next: Filter) {
    setFilter(next);
    setFilterRows(
      next === "all"
        ? null
        : new Set(
            sales
              .filter((_, index) => matchesFilter(next, evaluations[index]))
              .map((sale) => sale.rowNumber),
          ),
    );
  }

  // Enter walks the visible inputs in order, so a keyboard user can fill the
  // whole form without leaving the home row.
  function handleEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") {
      return;
    }
    event.preventDefault();
    const inputs = Array.from(
      listRef.current?.querySelectorAll<HTMLInputElement>("input") ?? [],
    );
    inputs[inputs.indexOf(event.currentTarget) + 1]?.focus();
  }

  const incompleteCount = summary.total - summary.complete - summary.errors;

  return (
    <div className="payments-form">
      <div className="payments-toolbar">
        <p className="payments-progress">
          <strong>
            {summary.complete} of {summary.total}
          </strong>{" "}
          sales ready
          {summary.errors > 0 ? (
            <span className="payments-progress-warning">
              {" "}
              · {summary.errors} need attention
            </span>
          ) : null}
        </p>

        <input
          type="search"
          className="payments-search"
          placeholder="Search customer, model or row"
          aria-label="Search sales"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />

        <div className="payments-filters" role="group" aria-label="Filter sales">
          {FILTERS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`payments-filter${filter === option.id ? " active" : ""}`}
              aria-pressed={filter === option.id}
              onClick={() => selectFilter(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="payments-list" ref={listRef}>
        {visible.length === 0 ? (
          <p className="empty-grid">No sales match this filter.</p>
        ) : null}

        {visible.map(({ sale, evaluation }) => {
          const fields = fieldsFor(sale, edits);
          const { issues } = evaluation;
          const rowLabel = `row ${sale.rowNumber}`;
          const downPayment = parseAmount(fields.downPayment);
          const hasDownPayment = downPayment !== null && !Number.isNaN(downPayment);
          return (
            <article
              key={sale.rowNumber}
              className={`payments-card ${evaluation.status}`}
              aria-label={`Sale ${rowLabel}`}
            >
              <header className="payments-card-header">
                <span className="payments-row-number">#{sale.rowNumber}</span>
                <span className="payments-customer">
                  {sale.customer || "Unnamed customer"}
                </span>
                {sale.model ? (
                  <span className="payments-model">{sale.model}</span>
                ) : null}
                {sale.invoiceNumber || sale.invoiceDate ? (
                  <span className="payments-invoice">
                    {[sale.invoiceNumber, sale.invoiceDate].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
                <span className={`payments-status ${evaluation.status}`}>
                  {evaluation.status === "complete" ? <CheckIcon /> : null}
                  {evaluation.status === "error" ? <AlertIcon /> : null}
                  {STATUS_LABELS[evaluation.status]}
                </span>
              </header>

              <div className="payments-fields">
                <div className="payments-field">
                  <label htmlFor={`payments-dp-${sale.rowNumber}`}>
                    Down payment (₹)
                  </label>
                  <input
                    id={`payments-dp-${sale.rowNumber}`}
                    type="text"
                    inputMode="decimal"
                    aria-label={`Down payment, ${rowLabel}`}
                    aria-invalid={issues.downPayment ? true : undefined}
                    value={fields.downPayment}
                    onChange={(event) =>
                      onFieldChange(sale.rowNumber, "downPayment", event.target.value)
                    }
                    onKeyDown={handleEnter}
                  />
                  {issues.downPayment ? (
                    <span className="payments-field-error">{issues.downPayment}</span>
                  ) : null}
                </div>

                <div className="payments-field">
                  <label htmlFor={`payments-out-${sale.rowNumber}`}>
                    Outstanding (₹)
                  </label>
                  <input
                    id={`payments-out-${sale.rowNumber}`}
                    type="text"
                    inputMode="decimal"
                    aria-label={`Outstanding, ${rowLabel}`}
                    aria-invalid={issues.outstanding ? true : undefined}
                    value={fields.outstanding}
                    onChange={(event) =>
                      onFieldChange(sale.rowNumber, "outstanding", event.target.value)
                    }
                    onKeyDown={handleEnter}
                  />
                  {issues.outstanding ? (
                    <span className="payments-field-error">{issues.outstanding}</span>
                  ) : null}
                </div>

                {hasDownPayment ? (
                  <label className="payments-cashbook">
                    <input
                      type="checkbox"
                      aria-label={`Verified in cashbook, ${rowLabel}`}
                      checked={cashbookVerified.has(sale.rowNumber)}
                      onChange={(event) =>
                        onCashbookChange(sale.rowNumber, event.target.checked)
                      }
                    />
                    Verified in cashbook
                  </label>
                ) : null}

                {evaluation.hasOutstanding ? (
                  <div className="payments-field payments-field-remark">
                    <label htmlFor={`payments-remark-${sale.rowNumber}`}>
                      Remark <span className="payments-required">*</span>
                    </label>
                    <input
                      id={`payments-remark-${sale.rowNumber}`}
                      type="text"
                      aria-label={`Remark, ${rowLabel}`}
                      aria-required="true"
                      aria-invalid={issues.remark ? true : undefined}
                      placeholder="Why is this amount outstanding?"
                      value={fields.remark}
                      onChange={(event) =>
                        onFieldChange(sale.rowNumber, "remark", event.target.value)
                      }
                      onKeyDown={handleEnter}
                    />
                    {issues.remark ? (
                      <span className="payments-field-error">{issues.remark}</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>

      <div className="accessories-footer payments-footer">
        <div>
          <p className="accessories-footer-line">
            {summary.complete} sale{summary.complete === 1 ? "" : "s"} to write · ₹
            {formatAmount(totalDownPayment)} down payment · ₹
            {formatAmount(totalOutstanding)} outstanding
          </p>
          {incompleteCount > 0 ? (
            <p className="accessories-footer-warning">
              {incompleteCount} sale{incompleteCount === 1 ? "" : "s"} still blank —
              those cells stay as they are.
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="primary-button"
          disabled={summary.entries.length === 0 || summary.errors > 0 || isApplying}
          onClick={onApply}
        >
          {isApplying ? "Writing to workbook…" : "Write to workbook"}
          {isApplying ? null : <ArrowRightIcon />}
        </button>
      </div>

      {error ? (
        <p className="error-banner" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
