import { useEffect, useState } from "react";
import { llm } from "../../api/llm";
import { getHideTestDbs, isTestDb } from "../../lib/testDatabases";

export type UseDbList = {
  dbs: string[];
  loaded: boolean;
  loadErr: string | null;
};

export function useDbList(): UseDbList {
  const [dbs, setDbs] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    llm
      .listDatabases()
      .then((r) => {
        if (cancelled) return;
        setDbs(getHideTestDbs() ? r.databases.filter((d) => !isTestDb(d)) : r.databases);
        setLoaded(true);
      })
      .catch((e) => {
        if (!cancelled) setLoadErr(String((e as Error)?.message ?? e));
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { dbs, loaded, loadErr };
}
