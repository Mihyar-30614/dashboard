import type { DbUsers } from "../api/llm";
import { ALL_USERS } from "./hooks/useDbUsers";
import Select, { type SelectOption } from "../ui/Select";

/** Seer labels a user "email · name"; the name goes on its own line. */
function userOptions(users: DbUsers): SelectOption[] {
  const people = users.users.map((u) => {
    const [label, ...rest] = (u.label || u.id).split(" · ");
    return { value: u.id, label, hint: rest.join(" · ") || undefined };
  });
  return users.can_read_all ? [{ value: ALL_USERS, label: "All users", pinned: true }, ...people] : people;
}

/** Which database, whose rows, and whether follow-ups see earlier turns. */
export default function ScopeBar({
  db,
  dbs,
  dbsLoaded,
  onDb,
  users,
  subject,
  onSubject,
  useCtx,
  onUseCtx,
}: {
  db: string;
  dbs: string[];
  dbsLoaded: boolean;
  onDb: (db: string) => void;
  users: DbUsers | null;
  subject: string;
  onSubject: (id: string) => void;
  useCtx: boolean;
  onUseCtx: (on: boolean) => void;
}) {
  const needsUser = !!users?.per_user_rows && !subject;
  return (
    <div className="an-scope">
      <Select
        className="an-scope__select"
        prefix="DB"
        aria-label="Database"
        value={db}
        options={dbs.map((d) => ({ value: d, label: d }))}
        placeholder={dbsLoaded ? "no databases" : "loading…"}
        disabled={dbs.length === 0}
        onChange={onDb}
      />

      {users?.per_user_rows && (
        <Select
          className={"an-scope__select an-scope__select--user" + (needsUser ? " is-needed" : "")}
          title={`${db} keeps rows per user (${users.owner_table}); answers only read the chosen user's rows`}
          prefix="Rows of"
          aria-label="Whose rows to read"
          value={subject}
          options={userOptions(users)}
          placeholder="choose a user…"
          onChange={onSubject}
        />
      )}

      <label
        className="an-scope__toggle"
        title="Answer with the earlier turns of this conversation as context"
      >
        <input type="checkbox" checked={useCtx} onChange={(e) => onUseCtx(e.target.checked)} />
        Follow-ups
      </label>
    </div>
  );
}
