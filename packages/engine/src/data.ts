import type { DeepReadonly } from '@ricochet/shared';

type Mutable<T> = T extends object ? { -readonly [K in keyof T]: Mutable<T[K]> } : T;

// Wire data is plain objects, arrays and primitives. This also works in a bare QuickJS realm.
export function copyData<T>(value: T): Mutable<T> {
  if (Array.isArray(value)) return value.map(v => copyData(v)) as Mutable<T>;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyData(v)])) as Mutable<T>;
  }
  return value as Mutable<T>;
}

export function freezeData<T>(value: T): DeepReadonly<T> {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) freezeData(v);
    Object.freeze(value);
  }
  return value as DeepReadonly<T>;
}
