import { useId } from 'react';
import type { Key, ReactNode } from 'react';
import Feedback from './Feedback';
import type { ReadState } from './Feedback';

interface Column<Row> {
  key: string;
  label: string;
  render: (row: Row) => ReactNode;
  numeric?: boolean;
}

interface DataTableProps<Row> {
  label: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => Key;
  state?: ReadState;
}

export default function DataTable<Row>({ label, columns, rows, rowKey, state }: DataTableProps<Row>) {
  const headingId = useId();
  const feedback = state ?? (rows.length === 0 ? { status: 'empty' } as const : undefined);

  return (
    <div className="table-panel">
      <div className="table-scroll" role="region" tabIndex={0} aria-labelledby={headingId}
        aria-busy={feedback?.status === 'loading' || undefined}>
        <table>
          <caption className="visually-hidden" id={headingId}>{label}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th scope="col" key={column.key} className={column.numeric ? 'numeric' : undefined}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!feedback && rows.map((row) => (
              <tr key={rowKey(row)}>
                {columns.map((column) => (
                  <td key={column.key} className={column.numeric ? 'numeric' : undefined}>
                    {column.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {feedback && <Feedback state={feedback} />}
    </div>
  );
}
