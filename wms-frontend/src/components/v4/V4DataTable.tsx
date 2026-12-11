import React, { useMemo, useState, useRef, useEffect } from 'react';
import { IconDots } from './V4Icons';
import { useI18n } from '../../i18n';

export interface V4Column<T> {
  readonly key: string;
  readonly title: React.ReactNode;
  readonly dataIndex?: keyof T;
  readonly width?: number | string;
  readonly align?: 'left' | 'center' | 'right';
  readonly sortable?: boolean;
  readonly sortValue?: (record: T) => string | number;
  readonly mono?: boolean;
  readonly render?: (record: T, index: number) => React.ReactNode;
}

export interface V4RowActionItem {
  readonly key: string;
  readonly label: React.ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}

export interface V4PaginationConfig {
  readonly current: number;
  readonly pageSize: number;
  readonly total: number;
  readonly onChange: (page: number, pageSize: number) => void;
}

export interface V4DataTableProps<T> {
  readonly columns: readonly V4Column<T>[];
  readonly dataSource: readonly T[];
  readonly rowKey: keyof T | ((record: T, index: number) => string);
  readonly loading?: boolean;
  readonly selectedRowKey?: string | null;
  readonly onRowClick?: (record: T) => void;
  readonly rowSelection?: {
    readonly selectedKeys: readonly string[];
    readonly onChange: (keys: string[]) => void;
  };
  readonly bulkActions?: React.ReactNode;
  readonly rowActions?: (record: T) => readonly V4RowActionItem[];
  readonly pagination?: V4PaginationConfig | false;
  readonly emptyText?: string;
  readonly toolbar?: React.ReactNode;
  readonly className?: string;
}

function getRowKeyValue<T>(
  record: T,
  index: number,
  rowKey: keyof T | ((record: T, index: number) => string)
): string {
  if (typeof rowKey === 'function') return rowKey(record, index);
  const raw = record[rowKey];
  return raw !== undefined && raw !== null ? String(raw) : String(index);
}

export function V4DataTable<T>({
  columns,
  dataSource,
  rowKey,
  loading = false,
  selectedRowKey,
  onRowClick,
  rowSelection,
  bulkActions,
  rowActions,
  pagination = false,
  emptyText,
  toolbar,
  className = '',
}: V4DataTableProps<T>) {
  const { tr } = useI18n();
  const [sortState, setSortState] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenuKey) return;
    const close = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenMenuKey(null);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [openMenuKey]);

  const sortedData = useMemo(() => {
    if (!sortState) return dataSource;
    const col = columns.find((c) => c.key === sortState.key);
    if (!col) return dataSource;
    const copy = [...dataSource];
    copy.sort((a, b) => {
      const va = col.sortValue
        ? col.sortValue(a)
        : col.dataIndex
          ? (a[col.dataIndex] as unknown as string | number)
          : '';
      const vb = col.sortValue
        ? col.sortValue(b)
        : col.dataIndex
          ? (b[col.dataIndex] as unknown as string | number)
          : '';
      if (typeof va === 'number' && typeof vb === 'number') {
        return sortState.dir === 'asc' ? va - vb : vb - va;
      }
      return sortState.dir === 'asc'
        ? String(va ?? '').localeCompare(String(vb ?? ''))
        : String(vb ?? '').localeCompare(String(va ?? ''));
    });
    return copy;
  }, [dataSource, sortState, columns]);

  const allRowKeys = useMemo(
    () => sortedData.map((r, i) => getRowKeyValue(r, i, rowKey)),
    [sortedData, rowKey]
  );

  const selectedSet = useMemo(
    () => new Set(rowSelection?.selectedKeys ?? []),
    [rowSelection?.selectedKeys]
  );

  const allSelected = allRowKeys.length > 0 && allRowKeys.every((k) => selectedSet.has(k));

  const toggleAll = () => {
    if (!rowSelection) return;
    rowSelection.onChange(allSelected ? [] : [...allRowKeys]);
  };

  const toggleOne = (key: string) => {
    if (!rowSelection) return;
    const next = new Set(selectedSet);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    rowSelection.onChange(Array.from(next));
  };

  const handleSort = (col: V4Column<T>) => {
    if (!col.sortable) return;
    setSortState((prev) => {
      if (!prev || prev.key !== col.key) return { key: col.key, dir: 'asc' };
      if (prev.dir === 'asc') return { key: col.key, dir: 'desc' };
      return null;
    });
  };

  const totalPages = pagination
    ? Math.max(1, Math.ceil(pagination.total / Math.max(1, pagination.pageSize)))
    : 1;

  return (
    <div ref={containerRef} className={`w-full ${className}`}>
      {toolbar && <div className="mb-3">{toolbar}</div>}

      {rowSelection && rowSelection.selectedKeys.length > 0 && bulkActions && (
        <div
          className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-full px-4 py-2"
          style={{
            backgroundColor: 'var(--primary-tint)',
            color: 'var(--primary)',
          }}
        >
          <span className="text-[12.5px] font-semibold tabular-nums">
            {tr(
              `${rowSelection.selectedKeys.length} selected`,
              `已勾选 ${rowSelection.selectedKeys.length} 项`
            )}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {bulkActions}
            <button
              type="button"
              onClick={() => rowSelection.onChange([])}
              className="rounded-full border-0 bg-transparent px-2.5 py-1 text-[12px] font-semibold text-v4-primary hover:underline cursor-pointer"
            >
              {tr('Clear', '清空')}
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="v4-table">
          <thead>
            <tr>
              {rowSelection && (
                <th style={{ width: 38 }}>
                  <input
                    type="checkbox"
                    aria-label={tr('Select all', '全选')}
                    checked={allSelected}
                    onChange={toggleAll}
                    className="h-4 w-4 cursor-pointer accent-[var(--primary)]"
                  />
                </th>
              )}
              {columns.map((col) => (
                <th
                  key={col.key}
                  style={{
                    width: col.width,
                    textAlign: col.align ?? 'left',
                    cursor: col.sortable ? 'pointer' : 'default',
                  }}
                  onClick={() => handleSort(col)}
                >
                  <span className="inline-flex items-center gap-1">
                    {col.title}
                    {col.sortable && (
                      <span className="text-[10px] opacity-75">
                        {sortState?.key === col.key
                          ? sortState.dir === 'asc'
                            ? '▲'
                            : '▼'
                          : '▾'}
                      </span>
                    )}
                  </span>
                </th>
              ))}
              {rowActions && (
                <th style={{ width: 48, textAlign: 'right' }}>
                  {tr('Action', '操作')}
                </th>
              )}
            </tr>
          </thead>

          <tbody>
            {loading ? (
              Array.from({ length: 5 }).map((_, idx) => (
                <tr key={`skeleton-${idx}`}>
                  <td
                    colSpan={columns.length + (rowSelection ? 1 : 0) + (rowActions ? 1 : 0)}
                    className="py-4"
                  >
                    <div
                      className="h-4 w-full animate-pulse rounded-full"
                      style={{ backgroundColor: 'var(--border-subtle)', opacity: 0.6 }}
                    />
                  </td>
                </tr>
              ))
            ) : sortedData.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (rowSelection ? 1 : 0) + (rowActions ? 1 : 0)}
                  className="py-12 text-center text-[13px] text-v4-muted"
                >
                  {emptyText || tr('No matching records found', '暂无匹配数据')}
                </td>
              </tr>
            ) : (
              sortedData.map((record, index) => {
                const key = getRowKeyValue(record, index, rowKey);
                const isSelected = selectedRowKey === key || selectedSet.has(key);
                const actions = rowActions ? rowActions(record) : [];

                return (
                  <tr
                    key={key}
                    className={`${isSelected ? 'v4-row-selected' : ''} ${
                      onRowClick ? 'cursor-pointer' : ''
                    }`}
                    onClick={() => onRowClick?.(record)}
                  >
                    {rowSelection && (
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={tr('Select row', '选择行')}
                          checked={selectedSet.has(key)}
                          onChange={() => toggleOne(key)}
                          className="h-4 w-4 cursor-pointer accent-[var(--primary)]"
                        />
                      </td>
                    )}
                    {columns.map((col) => {
                      const val = col.render
                        ? col.render(record, index)
                        : col.dataIndex
                          ? (record[col.dataIndex] as React.ReactNode)
                          : null;
                      return (
                        <td
                          key={col.key}
                          style={{ textAlign: col.align ?? 'left' }}
                          className={col.mono ? 'v4-mono text-[12.5px]' : undefined}
                        >
                          {val ?? '—'}
                        </td>
                      );
                    })}
                    {rowActions && (
                      <td
                        style={{ textAlign: 'right' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {actions.length > 0 && (
                          <div className="relative inline-block">
                            <button
                              type="button"
                              aria-label={tr('Row actions', '行操作')}
                              onClick={() =>
                                setOpenMenuKey((prev) => (prev === key ? null : key))
                              }
                              className="inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-transparent text-v4-muted hover:bg-v4-primary-tint hover:text-v4-primary transition-colors cursor-pointer"
                            >
                              <IconDots />
                            </button>
                            {openMenuKey === key && (
                              <div
                                className="absolute right-0 top-9 z-40 min-w-[144px] rounded-[14px] p-1.5 text-left"
                                style={{
                                  background: 'var(--bg-card)',
                                  border: '1px solid var(--border-subtle)',
                                  boxShadow: 'var(--popover-shadow)',
                                }}
                              >
                                {actions.map((act) => (
                                  <button
                                    key={act.key}
                                    type="button"
                                    disabled={act.disabled}
                                    onClick={() => {
                                      setOpenMenuKey(null);
                                      act.onClick();
                                    }}
                                    className="w-full flex items-center gap-2 rounded-[10px] border-0 bg-transparent px-3 py-2 text-left text-[12px] font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                    style={{
                                      color: act.danger
                                        ? 'var(--status-red)'
                                        : 'var(--primary)',
                                    }}
                                  >
                                    {act.label}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {pagination && pagination.total > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-v4-border text-[12px] text-v4-muted">
          <span className="tabular-nums">
            {tr(
              `Showing ${(pagination.current - 1) * pagination.pageSize + 1}–${Math.min(
                pagination.current * pagination.pageSize,
                pagination.total
              )} of ${pagination.total}`,
              `第 ${(pagination.current - 1) * pagination.pageSize + 1}–${Math.min(
                pagination.current * pagination.pageSize,
                pagination.total
              )} 条 / 共 ${pagination.total} 条`
            )}
          </span>
          <div className="flex items-center gap-2">
            <select
              aria-label={tr('Page size', '每页条数')}
              value={pagination.pageSize}
              onChange={(e) => pagination.onChange(1, Number(e.target.value))}
              className="v4-select h-8 py-0 text-[12px]"
            >
              {[10, 20, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size} / {tr('page', '页')}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={pagination.current <= 1}
              onClick={() => pagination.onChange(pagination.current - 1, pagination.pageSize)}
              className="v4-btn-ghost h-8 px-3 text-[12px]"
            >
              {tr('Prev', '上一页')}
            </button>
            <span className="tabular-nums px-2 font-semibold text-v4-heading">
              {pagination.current} / {totalPages}
            </span>
            <button
              type="button"
              disabled={pagination.current >= totalPages}
              onClick={() => pagination.onChange(pagination.current + 1, pagination.pageSize)}
              className="v4-btn-ghost h-8 px-3 text-[12px]"
            >
              {tr('Next', '下一页')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
