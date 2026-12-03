import { useCallback, useEffect, useState } from "react";

/**
 * localStorage-backed state, namespaced by plugin id so a copy published
 * under another package name never shares this plugin's preferences.
 *
 * bb may run several app windows at once; a `storage` event keeps other
 * windows in sync without realtime traffic.
 */
export function useLocalState<T>(
  key: string,
  initial: T,
  options: {
    pluginId: string;
    parse: (raw: unknown) => T | null;
    serialize?: (value: T) => string;
  },
): [T, (value: T | ((previous: T) => T)) => void] {
  const storageKey = `${options.pluginId}:${key}`;
  const serialize = options.serialize ?? JSON.stringify;

  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return initial;
      return options.parse(JSON.parse(raw)) ?? initial;
    } catch {
      return initial;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, serialize(value));
    } catch {
      // Quota or privacy mode: preferences just stop persisting.
    }
  }, [storageKey, serialize, value]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey || event.newValue === null) return;
      try {
        const parsed = options.parse(JSON.parse(event.newValue));
        if (parsed !== null) setValue(parsed);
      } catch {
        // Ignore a malformed write from another window.
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const update = useCallback((next: T | ((previous: T) => T)) => {
    setValue((previous) =>
      typeof next === "function" ? (next as (p: T) => T)(previous) : next,
    );
  }, []);

  return [value, update];
}
