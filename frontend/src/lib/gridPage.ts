import { useCallback, useRef } from "react";
import type {
  FirstDataRenderedEvent,
  GridApi,
  GridReadyEvent,
  PaginationChangedEvent,
} from "ag-grid-community";

type PagingApi = Pick<
  GridApi,
  "paginationGetCurrentPage" | "paginationGetTotalPages" | "paginationGoToPage"
>;

/** The saved page, clamped to the pages the grid now has. */
export function clampPage(savedPage: number, totalPages: number): number {
  return Math.max(0, Math.min(savedPage, totalPages - 1));
}

/**
 * Remembers which page a paginated grid was on, for as long as the calling
 * component lives. AG Grid starts a remounted grid, or one handed new row
 * data, on page 1; these handlers put it back on the saved page instead.
 */
export function usePersistentGridPage() {
  const savedPage = useRef(0);
  // Ignore the page-1 events AG Grid fires while a fresh grid loads its data.
  const ready = useRef(false);

  const restore = useCallback((api: PagingApi) => {
    const target = clampPage(savedPage.current, api.paginationGetTotalPages());
    if (api.paginationGetCurrentPage() !== target) {
      api.paginationGoToPage(target);
    }
  }, []);

  const onGridReady = useCallback((_event: GridReadyEvent) => {
    ready.current = false;
  }, []);

  const onFirstDataRendered = useCallback(
    (event: FirstDataRenderedEvent) => {
      restore(event.api);
      ready.current = true;
    },
    [restore],
  );

  const onPaginationChanged = useCallback(
    (event: PaginationChangedEvent) => {
      if (!ready.current) {
        return;
      }
      if (event.newData) {
        restore(event.api);
        return;
      }
      savedPage.current = event.api.paginationGetCurrentPage();
    },
    [restore],
  );

  return { onGridReady, onFirstDataRendered, onPaginationChanged };
}
