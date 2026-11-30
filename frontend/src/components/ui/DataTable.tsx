import type { ReactNode } from "react";
import { cx } from "../../utils/cx";
import { Skeleton } from "./Skeleton";

export interface Column<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string; // width / alignment for this column, e.g. "w-40 text-right"
  skeletonClassName?: string; // size of the loading placeholder, e.g. "w-24"
}

export interface DataTableProps<T> {
  columns: readonly Column<T>[];
  rows: readonly T[];
  getRowKey: (row: T) => string;
  caption: string; // read by screen readers, hidden visually
  loading?: boolean;
  skeletonRows?: number;
  empty?: ReactNode; // shown when not loading and there are no rows
  footer?: ReactNode; // e.g. pagination
}

// Generic table: the caller describes columns once; the table handles loading, empty and data states.
export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  caption,
  loading = false,
  skeletonRows = 6,
  empty,
  footer,
}: DataTableProps<T>) {
  const showEmpty = !loading && rows.length === 0;

  return (
    <div className="overflow-hidden rounded-2xl border border-ink-700 bg-ink-900 shadow-card">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left" aria-busy={loading || undefined}>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-ink-700">
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cx("px-5 py-3 text-2xs font-semibold tracking-[0.06em] text-ink-400 uppercase", column.className)}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading &&
              Array.from({ length: skeletonRows }, (_, index) => (
                <tr key={`skeleton-${index}`} data-testid="skeleton-row" className="border-b border-ink-700/60 last:border-0">
                  {columns.map((column) => (
                    <td key={column.id} className={cx("px-5 py-4", column.className)}>
                      <Skeleton className={cx("h-3.5", column.skeletonClassName ?? "w-3/4")} />
                    </td>
                  ))}
                </tr>
              ))}

            {!loading &&
              rows.map((row) => (
                <tr
                  key={getRowKey(row)}
                  className="border-b border-ink-700/60 transition-colors last:border-0 hover:bg-ink-850"
                >
                  {columns.map((column) => (
                    <td key={column.id} className={cx("px-5 py-3.5 text-base text-ink-200", column.className)}>
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}

            {showEmpty && (
              <tr>
                <td colSpan={columns.length}>{empty ?? <p className="px-5 py-10 text-center text-ink-400">Nothing here yet.</p>}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {footer && <div className="border-t border-ink-700 px-5 py-3">{footer}</div>}
    </div>
  );
}
