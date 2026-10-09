import { useState } from "react";

import type { ModelGroup } from "../lib/accessories";
import type { PriceListMatch } from "../workflowTypes";
import { FileDropZone } from "./FileDropZone";

type PriceListUploadProps = {
  groups: ModelGroup[];
  onMatched: (matches: Record<string, PriceListMatch>) => void;
};

/** Upload the dealer price-list PDF and hand back its Acc. amount per model. */
export function PriceListUpload({ groups, onMatched }: PriceListUploadProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [isReading, setIsReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);

  async function handleFilesChange(next: File[]) {
    setFiles(next);
    setError(null);
    setSummary(null);
    if (next.length === 0) {
      return;
    }

    const formData = new FormData();
    formData.append("priceList", next[0]);
    formData.append("models", JSON.stringify(groups.map((group) => group.label)));

    setIsReading(true);
    try {
      const response = await fetch("/api/accessories/price-list", {
        method: "POST",
        body: formData,
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.error ?? "Reading the price list failed.");
      }

      const list = payload.matches as PriceListMatch[];
      const matches: Record<string, PriceListMatch> = {};
      groups.forEach((group, index) => {
        matches[group.key] = list[index];
      });
      onMatched(matches);

      const found = list.filter((match) => match.amount !== null).length;
      const toPick = list.filter((match) => match.options.length > 0).length;
      setSummary(
        `Price list matched ${found} of ${groups.length} models` +
          (toPick > 0 ? ` · ${toPick} need you to pick a variant` : ""),
      );
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Reading the price list failed.",
      );
    } finally {
      setIsReading(false);
    }
  }

  return (
    <div className="price-list-upload">
      <FileDropZone
        id="price-list-pdf"
        label="Price list (optional)"
        accept=".pdf"
        hint="Fills each model's amount from the Acc. column. Models you already typed are kept."
        files={files}
        onFilesChange={(next) => {
          void handleFilesChange(next);
        }}
      />
      {isReading ? <p className="process-note">Reading price list…</p> : null}
      {summary ? <p className="process-note">{summary}</p> : null}
      {error ? (
        <p className="error-banner" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
