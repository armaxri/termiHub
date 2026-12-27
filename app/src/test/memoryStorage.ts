/**
 * An in-memory `localStorage` for tests: jsdom's is not usable under every Node
 * the suite runs on.
 */
export function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, String(value)),
  };
}

/** Give `window` a fresh, empty in-memory `localStorage`. Call it in `beforeEach`. */
export function installMemoryStorage(): Storage {
  const storage = createMemoryStorage();
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
  return storage;
}
