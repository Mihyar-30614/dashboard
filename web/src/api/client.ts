import { checkConnection, deviceOffline, OFFLINE_CHANGE_MESSAGE } from "../lib/connection";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  if (method !== "GET" && deviceOffline()) throw new ApiError(0, OFFLINE_CHANGE_MESSAGE);
  const res = await fetch(path, {
    method,
    credentials: "include",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch((error) => {
    void checkConnection();
    throw error;
  });
  if (res.status === 401) {
    if (location.pathname !== "/login")
      location.href =
        "/login?next=" + encodeURIComponent(location.pathname + location.search);
    throw new ApiError(401, "unauthorized");
  }
  if (!res.ok) throw new ApiError(res.status, (await res.text()) || res.statusText);
  return res.json();
}

export const api = {
  get: <T>(p: string) => request<T>("GET", p),
  post: <T>(p: string, b?: unknown) => request<T>("POST", p, b),
  put: <T>(p: string, b: unknown) => request<T>("PUT", p, b),
  patch: <T>(p: string, b: unknown) => request<T>("PATCH", p, b),
  del: <T>(p: string) => request<T>("DELETE", p),
};
