const KEY = "settings:hide_test_dbs";

/** Per-browser preference, off until turned on in Settings. */
export function getHideTestDbs(): boolean {
  return window.localStorage.getItem(KEY) === "1";
}

export function setHideTestDbs(on: boolean) {
  window.localStorage.setItem(KEY, on ? "1" : "0");
}

export function isTestDb(name: string): boolean {
  return /_(test|dev|demo)$/i.test(name);
}
