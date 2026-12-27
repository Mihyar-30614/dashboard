export class Cache {
  constructor({ max = 500 } = {}) {
    this.max = max;
    this.map = new Map();
    this.pending = new Map();
  }

  set(key, value, ttlMs) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, until: Date.now() + ttlMs });
    if (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
  }

  get(key) {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.until <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }

  size() {
    return this.map.size;
  }

  // Concurrent readers share one collection. Clearing the cache detaches any
  // old work so it cannot overwrite a newer result after a config change.
  async load(key, ttl, collect, { fresh = false } = {}) {
    if (this.pending.has(key)) return this.pending.get(key);
    const hit = this.get(key);
    if (!fresh && hit !== undefined) return hit;

    const task = Promise.resolve().then(collect);
    this.pending.set(key, task);
    try {
      const value = await task;
      const duration = typeof ttl === "function" ? ttl(value) : ttl;
      if (duration > 0 && this.pending.get(key) === task) this.set(key, value, duration);
      return value;
    } finally {
      if (this.pending.get(key) === task) this.pending.delete(key);
    }
  }

  invalidatePrefix(prefix) {
    for (const map of [this.pending, this.map]) {
      for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    }
  }

  clear() {
    this.pending.clear();
    this.map.clear();
  }
}

export const metricsCache = new Cache({ max: 1000 });
export const appsCache = new Cache({ max: 10 });
