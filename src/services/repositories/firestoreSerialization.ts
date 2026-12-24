function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function serializeTimestampValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;

    if (typeof obj.toDate === 'function') {
      const d = (obj as { toDate: () => unknown }).toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) {
        return d.toISOString();
      }
    }

    if (typeof obj.toMillis === 'function') {
      const ms = (obj as { toMillis: () => unknown }).toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) {
        return new Date(ms).toISOString();
      }
    }

    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const ns =
        typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
          ? obj.nanoseconds
          : 0;
      const ms = obj.seconds * 1000 + Math.floor(ns / 1_000_000);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }

    if (typeof obj._seconds === 'number' && Number.isFinite(obj._seconds)) {
      const ns =
        typeof obj._nanoseconds === 'number' && Number.isFinite(obj._nanoseconds)
          ? obj._nanoseconds
          : 0;
      const ms = obj._seconds * 1000 + Math.floor(ns / 1_000_000);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    }

    if (
      typeof obj.timestampValue === 'string' &&
      Object.keys(obj).length === 1
    ) {
      const parsed = Date.parse(obj.timestampValue);
      return Number.isFinite(parsed)
        ? new Date(parsed).toISOString()
        : obj.timestampValue;
    }
  }

  if (Array.isArray(value)) {
    return value.map((item) => serializeTimestampValue(item));
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = serializeTimestampValue(v);
    }
    return out;
  }

  return value;
}

export function normalizeDocData<T extends Record<string, unknown>>(
  docId: string,
  rawData: Record<string, unknown>,
  idField?: keyof T,
  options?: { forceDocId?: boolean }
): T {
  const serialized = serializeTimestampValue(rawData) as Record<string, unknown>;
  if (idField && (options?.forceDocId || !serialized[idField as string])) {
    serialized[idField as string] = docId;
  }
  return serialized as T;
}
