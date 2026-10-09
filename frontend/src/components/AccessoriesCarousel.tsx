import { useEffect, useRef, useState } from "react";

import {
  formatAmount,
  groupTotal,
  parseAmount,
  resolveEntries,
} from "../lib/accessories";
import type { ModelGroup } from "../lib/accessories";
import type { PriceListMatch } from "../workflowTypes";
import { ArrowRightIcon, ChevronLeftIcon } from "./icons";

type AccessoriesCarouselProps = {
  groups: ModelGroup[];
  priceListMatches: Record<string, PriceListMatch>;
  groupValues: Record<string, string>;
  overrides: Record<number, string>;
  isApplying: boolean;
  error: string | null;
  onGroupValueChange: (key: string, value: string) => void;
  onOverrideChange: (rowNumber: number, value: string) => void;
  onApply: () => void;
};

function isFilled(
  group: ModelGroup,
  groupValues: Record<string, string>,
  overrides: Record<number, string>,
): boolean {
  if (parseAmount(groupValues[group.key] ?? "") !== null) {
    return true;
  }
  return group.rowNumbers.some(
    (rowNumber) => parseAmount(overrides[rowNumber] ?? "") !== null,
  );
}

export function AccessoriesCarousel({
  groups,
  priceListMatches,
  groupValues,
  overrides,
  isApplying,
  error,
  onGroupValueChange,
  onOverrideChange,
  onApply,
}: AccessoriesCarouselProps) {
  const [cursor, setCursor] = useState(0);
  const [isListOpen, setIsListOpen] = useState(false);
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const safeCursor = Math.min(cursor, Math.max(groups.length - 1, 0));
  const group = groups[safeCursor];

  useEffect(() => {
    amountInputRef.current?.focus();
  }, [safeCursor]);

  if (!group) {
    return (
      <p className="empty-grid">
        This workbook has no Model Name column, so accessories cannot be grouped
        by model. Generate the workbook in Stage 1, or upload one that has it.
      </p>
    );
  }

  const filledCount = groups.filter((entry) =>
    isFilled(entry, groupValues, overrides),
  ).length;
  const entries = resolveEntries(groups, groupValues, overrides);
  const grandTotal = entries.reduce((total, entry) => total + entry.value, 0);
  const rawValue = groupValues[group.key] ?? "";
  const parsed = parseAmount(rawValue);
  const isInvalid = Number.isNaN(parsed);
  const overriddenCount = group.rowNumbers.filter(
    (rowNumber) => parseAmount(overrides[rowNumber] ?? "") !== null,
  ).length;
  const bikeCount = group.rowNumbers.length;
  const priceListMatch = priceListMatches[group.key];
  const alreadyFilled = group.existingValues.filter(
    (value) => value !== null,
  ).length;

  function move(step: number) {
    setCursor((current) => {
      const next = current + step;
      if (next < 0 || next > groups.length - 1) {
        return current;
      }
      return next;
    });
  }

  return (
    <div className="accessories-stage">
      <div className="accessories-progress-row">
        <span>
          Model {safeCursor + 1} of {groups.length}
        </span>
        <span>
          {filledCount} filled · {groups.length - filledCount} left
        </span>
      </div>

      <div className="accessories-rail" role="tablist" aria-label="Models">
        {groups.map((entry, index) => {
          const state = isFilled(entry, groupValues, overrides)
            ? "filled"
            : "empty";
          return (
            <button
              key={entry.key || "__blank__"}
              type="button"
              role="tab"
              aria-selected={index === safeCursor}
              aria-label={entry.label || "Model not specified"}
              title={entry.label || "Model not specified"}
              className={
                index === safeCursor
                  ? `accessories-rail-segment current ${state}`
                  : `accessories-rail-segment ${state}`
              }
              onClick={() => setCursor(index)}
            />
          );
        })}
      </div>

      <div className="accessories-carousel">
        <button
          type="button"
          className="carousel-nav"
          aria-label="Previous model"
          disabled={safeCursor === 0}
          onClick={() => move(-1)}
        >
          <ChevronLeftIcon />
        </button>

        <div className="accessories-card">
          <div className="accessories-card-header">
            <div>
              <h3>{group.label || "Model not specified"}</h3>
              <p className="accessories-card-rows">
                Rows {group.rowNumbers.join(", ")}
              </p>
            </div>
            <span className="accessories-count-badge">
              {bikeCount} bike{bikeCount === 1 ? "" : "s"}
            </span>
          </div>

          <div className="accessories-amount-row">
            <label htmlFor="accessories-amount">Accessories ₹</label>
            <input
              id="accessories-amount"
              ref={amountInputRef}
              type="text"
              inputMode="decimal"
              value={rawValue}
              placeholder="3250"
              aria-invalid={isInvalid}
              onChange={(event) =>
                onGroupValueChange(group.key, event.target.value)
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isInvalid) {
                  event.preventDefault();
                  move(1);
                }
              }}
            />
          </div>

          {isInvalid ? (
            <p className="accessories-field-error" role="alert">
              Enter a number, or leave it blank to skip this model.
            </p>
          ) : (
            <p className="accessories-applies-note">
              {parsed === null
                ? `Nothing written for these ${bikeCount} bike${bikeCount === 1 ? "" : "s"} yet.`
                : `Applies to all ${bikeCount} bike${bikeCount === 1 ? "" : "s"} · ₹${formatAmount(groupTotal(group, groupValues, overrides))} total`}
              {alreadyFilled > 0
                ? ` · ${alreadyFilled} already filled in the workbook`
                : ""}
            </p>
          )}

          {priceListMatch?.source ? (
            <p className="accessories-applies-note">
              Price list: {priceListMatch.source} · ₹
              {formatAmount(priceListMatch.amount ?? 0)}
            </p>
          ) : null}
          {priceListMatch?.options.length ? (
            <div className="accessories-applies-note">
              Price list variants disagree — pick one:
              {priceListMatch.options.map((option) => (
                <button
                  key={option.model}
                  type="button"
                  className="link-button"
                  onClick={() =>
                    onGroupValueChange(group.key, String(option.accessories))
                  }
                >
                  {option.model} · ₹{formatAmount(option.accessories)}
                </button>
              ))}
            </div>
          ) : null}

          <div className="accessories-group-list">
            <button
              type="button"
              className="link-button"
              aria-expanded={isListOpen}
              onClick={() => setIsListOpen((open) => !open)}
            >
              {isListOpen ? "Hide bikes" : "Bikes in this group"}
              {overriddenCount > 0
                ? ` · ${overriddenCount} overridden`
                : ""}
            </button>

            {isListOpen ? (
              <table className="accessories-row-table">
                <tbody>
                  {group.rowNumbers.map((rowNumber, index) => (
                    <tr key={rowNumber}>
                      <td className="accessories-row-number">{rowNumber}</td>
                      <td>{group.customerNames[index] || "—"}</td>
                      <td>
                        <input
                          type="text"
                          inputMode="decimal"
                          className="accessories-override-input"
                          aria-label={`Override row ${rowNumber}`}
                          placeholder={parsed === null ? "—" : formatAmount(parsed)}
                          value={overrides[rowNumber] ?? ""}
                          onChange={(event) =>
                            onOverrideChange(rowNumber, event.target.value)
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>

          {safeCursor < groups.length - 1 ? (
            <div className="accessories-card-actions">
              <button
                type="button"
                className="secondary-button"
                onClick={() => move(1)}
              >
                Save and next
                <ArrowRightIcon />
              </button>
              <span className="process-note">Enter to advance</span>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className="carousel-nav next"
          aria-label="Next model"
          disabled={safeCursor === groups.length - 1}
          onClick={() => move(1)}
        >
          <ChevronLeftIcon />
        </button>
      </div>

      <div className="accessories-footer">
        <div>
          <p className="accessories-footer-line">
            {groups.length} model{groups.length === 1 ? "" : "s"} ·{" "}
            {entries.length} row{entries.length === 1 ? "" : "s"} to write · ₹
            {formatAmount(grandTotal)} accessories
          </p>
          {filledCount < groups.length ? (
            <p className="accessories-footer-warning">
              {groups.length - filledCount} model
              {groups.length - filledCount === 1 ? "" : "s"} still blank — those
              cells stay as they are.
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="primary-button"
          disabled={entries.length === 0 || isApplying}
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
