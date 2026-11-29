// Virtualised, sortable table. Only the rows in view are in the DOM, so 20k rows scroll smoothly.
// Sorting is owned by the caller (it lives in the URL); the table only reports header clicks.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { SortSpec, SortValue } from "../lib/sort";
import { sortBy } from "../lib/sort";

export interface Column<T> {
  key: string;
  header: string;
  /** Minimum width in px. */
  width: number;
  /** Takes the remaining space. */
  grow?: boolean;
  align?: "left" | "right" | "center";
  render: (row: T) => ReactNode;
  /** Value used for sorting; columns without it are not sortable. */
  sortValue?: (row: T) => SortValue;
  /** First click sorts descending (numbers, times). */
  descFirst?: boolean;
  /** Tooltip for the header. */
  hint?: string;
}

interface Props<T> {
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string;
  sort?: SortSpec;
  onSort?: (key: string, descFirst: boolean) => void;
  onRowClick?: (row: T) => void;
  selectedKey?: string | null;
  rowHeight?: number;
  /** Fixed height; when omitted the table grows with its rows up to `maxHeight`. */
  height?: number;
  maxHeight?: number;
  /** Fill the parent (which must have a height). */
  fill?: boolean;
  label: string;
  empty?: ReactNode;
  rowClass?: (row: T) => string | undefined;
}

const OVERSCAN = 8;

export function DataTable<T>(props: Props<T>) {
  const { rows, columns, rowKey, sort, onSort, onRowClick, selectedKey, label, empty, rowClass } = props;
  const rowH = props.rowHeight ?? 30;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);

  const template = useMemo(
    () => columns.map((c) => (c.grow ? `minmax(${c.width}px, 1fr)` : `${c.width}px`)).join(" "),
    [columns],
  );
  const minWidth = useMemo(() => columns.reduce((s, c) => s + c.width, 0), [columns]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (el) setScrollTop(el.scrollTop);
  }, []);

  const headerH = 32;
  const total = rows.length * rowH;
  const first = Math.max(0, Math.floor((scrollTop - headerH) / rowH) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / rowH) + OVERSCAN);
  const visible = rows.slice(first, last);

  const style: CSSProperties = {};
  if (props.fill) style.height = "100%";
  else if (props.height) style.height = props.height;
  else style.maxHeight = props.maxHeight ?? 640;

  const focusRow = (i: number) => {
    const el = scroller.current;
    if (!el || i < 0 || i >= rows.length) return;
    const top = headerH + i * rowH;
    if (top < el.scrollTop + headerH) el.scrollTop = top - headerH;
    else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight;
    // The row may only exist after the scroll re-render.
    requestAnimationFrame(() => {
      el.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus();
    });
  };

  const onRowKey = (e: KeyboardEvent<HTMLDivElement>, i: number, row: T) => {
    // Keys pressed on a control inside the row (e.g. a filter link) belong to that control.
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onRowClick?.(row);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRow(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusRow(i - 1);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      focusRow(Math.min(rows.length - 1, i + Math.floor(viewH / rowH) - 1));
    } else if (e.key === "PageUp") {
      e.preventDefault();
      focusRow(Math.max(0, i - Math.floor(viewH / rowH) + 1));
    }
  };

  // Keep scroll position sane when the row count shrinks (e.g. after filtering).
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollTop > total) el.scrollTop = 0;
  }, [total]);

  return (
    <div
      className="dt"
      ref={scroller}
      onScroll={onScroll}
      style={style}
      role="table"
      aria-label={label}
      aria-rowcount={rows.length + 1}
    >
      <div className="dt-inner" style={{ minWidth, height: headerH + total }}>
        <div className="dt-head" role="row" style={{ gridTemplateColumns: template, height: headerH }}>
          {columns.map((c) => {
            const sortable = Boolean(c.sortValue && onSort);
            const active = sort?.key === c.key;
            const ariaSort = active ? (sort?.desc ? "descending" : "ascending") : "none";
            return (
              <div key={c.key} role="columnheader" aria-sort={sortable ? ariaSort : undefined} className={`dt-th a-${c.align ?? "left"}`} title={c.hint}>
                {sortable ? (
                  <button type="button" className={`dt-sort${active ? " on" : ""}`} onClick={() => onSort?.(c.key, Boolean(c.descFirst))}>
                    <span>{c.header}</span>
                    <span className="dt-arrow" aria-hidden="true">
                      {active ? (sort?.desc ? "▾" : "▴") : "▴"}
                    </span>
                  </button>
                ) : (
                  <span className="dt-plain">{c.header}</span>
                )}
              </div>
            );
          })}
        </div>
        {rows.length === 0 ? (
          <div className="dt-empty">{empty ?? "Nothing to show."}</div>
        ) : (
          <div className="dt-body" style={{ transform: `translateY(${first * rowH}px)` }}>
            {visible.map((row, k) => {
              const i = first + k;
              const key = rowKey(row);
              const sel = selectedKey === key;
              return (
                <div
                  key={key}
                  role="row"
                  aria-rowindex={i + 2}
                  aria-selected={onRowClick ? sel : undefined}
                  data-row={i}
                  tabIndex={onRowClick ? 0 : -1}
                  className={`dt-row${sel ? " sel" : ""}${onRowClick ? " click" : ""}${i % 2 ? " odd" : ""}${rowClass ? ` ${rowClass(row) ?? ""}` : ""}`}
                  style={{ gridTemplateColumns: template, height: rowH }}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  onKeyDown={onRowClick ? (e) => onRowKey(e, i, row) : undefined}
                >
                  {columns.map((c) => (
                    <div key={c.key} role="cell" className={`dt-td a-${c.align ?? "left"}`}>
                      {c.render(row)}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Sorts rows with the column's sortValue; falls back to the given order for unknown keys. */
export function useSortedRows<T>(rows: readonly T[], columns: readonly Column<T>[], sort: SortSpec, tie?: (row: T) => SortValue): T[] {
  return useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    if (!col?.sortValue) return rows.slice();
    return sortBy(rows, col.sortValue, sort.desc, tie);
  }, [rows, columns, sort.key, sort.desc, tie]);
}
