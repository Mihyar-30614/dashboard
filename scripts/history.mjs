import "dotenv/config";
import { readFile } from "node:fs/promises";
import { dbPool } from "../server/db.js";
import { compactHistory } from "../server/history.js";

try {
  const action = process.argv[2];
  if (action === "migrate") {
    await dbPool.query(await readFile(new URL("../operations/metric-hourly.sql", import.meta.url), "utf8"));
    console.log("Hourly history table ready");
  } else if (action === "compact") {
    console.log(await compactHistory());
  } else {
    throw new Error("Expected migrate or compact");
  }
} finally {
  await dbPool.end();
}
