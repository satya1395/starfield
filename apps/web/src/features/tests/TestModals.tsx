import { Button, cn, Dialog, DialogContent, Spinner, toast } from "@starfield/ui";
import { useQuery } from "@tanstack/react-query";
import { compiledSqlQuery, failingRowsQuery } from "@/lib/api/queries";

export type TestModal =
  | { kind: "rows"; test: string; total: number }
  | { kind: "sql"; test: string }
  | null;

/** Failing rows / compiled SQL dialogs shared by Run detail, Tests, Issues and Model detail. */
export function TestModals({
  workspace,
  project,
  modal,
  onClose,
}: {
  workspace: string;
  project: string;
  modal: TestModal;
  onClose: () => void;
}) {
  return (
    <Dialog open={modal !== null} onOpenChange={(o) => !o && onClose()}>
      {modal?.kind === "rows" ? (
        <RowsModal workspace={workspace} project={project} {...modal} />
      ) : null}
      {modal?.kind === "sql" ? (
        <SqlModal workspace={workspace} project={project} {...modal} />
      ) : null}
    </Dialog>
  );
}

/** What the dialog shows before there is data: the spinner, or why there will not be any. */
function Waiting({ failed }: { failed: boolean }) {
  return (
    <div className="flex items-center justify-center px-5 py-10 text-sm text-fg-subtle">
      {failed ? "starfield has no record of this test yet." : <Spinner size={14} />}
    </div>
  );
}

const Sql = ({ sql }: { sql: string }) => (
  <pre className="overflow-x-auto bg-console px-5 py-4 font-mono text-sm leading-[19px] text-console-fg">
    {sql}
  </pre>
);

const Unavailable = ({ why }: { why: string }) => (
  <p className="px-5 py-4 text-sm text-fg-muted">{why}</p>
);

function CopySql({ sql }: { sql: string }) {
  return (
    <Button
      size="sm"
      onClick={() => {
        void navigator.clipboard?.writeText(sql);
        toast.info("SQL copied to clipboard");
      }}
    >
      Copy SQL
    </Button>
  );
}

function RowsModal({
  workspace,
  project,
  test,
  total,
}: {
  workspace: string;
  project: string;
  test: string;
  total: number;
}) {
  const { data, isError } = useQuery(failingRowsQuery(workspace, project, test));
  const why = data?.unavailable;
  return (
    <DialogContent
      title={`Failing rows · ${test}`}
      subtitle={why ? `${total.toLocaleString()} failing rows` : data?.query}
      width={760}
      actions={why && data.query ? <CopySql sql={data.query} /> : undefined}
      footer={
        data && !why ? (
          <span className="flex-1 text-sm text-fg-subtle">
            Showing {data.rows.length} of {data.total.toLocaleString()} failing rows.
          </span>
        ) : null
      }
    >
      {!data ? (
        <Waiting failed={isError} />
      ) : why ? (
        <>
          <Unavailable why={why} />
          {data.query ? <Sql sql={data.query} /> : null}
        </>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse font-mono text-sm">
            <thead className="bg-surface-subtle">
              <tr>
                {data.columns.map((c) => (
                  <th
                    key={c}
                    className="px-4 py-1.5 text-left text-xs font-medium tracking-wider text-fg-subtle uppercase"
                  >
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, i) => (
                <tr key={row.join("|") + String(i)} className="border-t border-border-subtle">
                  {row.map((v, j) => (
                    <td
                      key={`${data.columns[j]}`}
                      className={cn("px-4 py-1.5", v === null && "text-err-fg italic")}
                    >
                      {v ?? "null"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </DialogContent>
  );
}

function SqlModal({
  workspace,
  project,
  test,
}: {
  workspace: string;
  project: string;
  test: string;
}) {
  const { data, isError } = useQuery(compiledSqlQuery(workspace, project, test));
  return (
    <DialogContent
      title={`Compiled SQL · ${test}`}
      subtitle={data?.path}
      width={760}
      actions={data?.sql ? <CopySql sql={data.sql} /> : undefined}
    >
      {!data ? (
        <Waiting failed={isError} />
      ) : data.unavailable ? (
        <Unavailable why={data.unavailable} />
      ) : (
        <Sql sql={data.sql} />
      )}
    </DialogContent>
  );
}
