import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type {
  FirstDataRenderedEvent,
  GridReadyEvent,
  PaginationChangedEvent,
} from "ag-grid-community";

import { clampPage, usePersistentGridPage } from "./gridPage";

/** A stand-in for AG Grid's paging API: starts on page 1, like a fresh grid. */
function fakeGrid(totalPages: number) {
  const api = {
    page: 0,
    totalPages,
    paginationGetCurrentPage: () => api.page,
    paginationGetTotalPages: () => api.totalPages,
    paginationGoToPage: (page: number) => {
      api.page = page;
    },
  };
  return api;
}

type FakeGrid = ReturnType<typeof fakeGrid>;
type Handlers = ReturnType<typeof usePersistentGridPage>;

function mount(handlers: Handlers, grid: FakeGrid) {
  handlers.onGridReady({ api: grid } as unknown as GridReadyEvent);
  // A fresh grid reports page 1 while it loads; this must not wipe the saved page.
  handlers.onPaginationChanged({
    api: grid,
    newData: true,
  } as unknown as PaginationChangedEvent);
  handlers.onFirstDataRendered({ api: grid } as unknown as FirstDataRenderedEvent);
}

function goToPage(handlers: Handlers, grid: FakeGrid, page: number) {
  grid.page = page;
  handlers.onPaginationChanged({
    api: grid,
    newPage: true,
  } as unknown as PaginationChangedEvent);
}

describe("usePersistentGridPage", () => {
  it("puts a remounted grid back on the page it was on", () => {
    const { result } = renderHook(() => usePersistentGridPage());

    const first = fakeGrid(5);
    mount(result.current, first);
    goToPage(result.current, first, 2);

    // Switching to Needs attention and back mounts a brand-new grid.
    const second = fakeGrid(5);
    mount(result.current, second);

    expect(second.page).toBe(2);
  });

  it("keeps the page when the grid is handed new row data", () => {
    const { result } = renderHook(() => usePersistentGridPage());
    const grid = fakeGrid(5);
    mount(result.current, grid);
    goToPage(result.current, grid, 2);

    // AG Grid resets to page 1 when the worksheet is updated after an edit.
    grid.page = 0;
    result.current.onPaginationChanged({
      api: grid,
      newData: true,
    } as unknown as PaginationChangedEvent);

    expect(grid.page).toBe(2);
  });

  it("starts a fresh panel on page 1", () => {
    const { result } = renderHook(() => usePersistentGridPage());
    const grid = fakeGrid(5);
    mount(result.current, grid);

    expect(grid.page).toBe(0);
  });
});

describe("clampPage", () => {
  it("falls back to the last page when the saved one no longer exists", () => {
    expect(clampPage(4, 3)).toBe(2);
    expect(clampPage(1, 3)).toBe(1);
    expect(clampPage(2, 0)).toBe(0);
  });
});
