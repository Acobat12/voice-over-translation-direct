export const aliceStorage = {
  async get<T>(key: string): Promise<T | undefined> {
    if (typeof GM_getValue === "function")
      return GM_getValue<T | undefined>(key);
    return await GM.getValue!<T | undefined>(key);
  },
  async set(key: string, value: any): Promise<void> {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    await GM.setValue!(key, value);
  },
  async remove(key: string): Promise<void> {
    if (typeof GM_deleteValue === "function") {
      GM_deleteValue(key);
      return;
    }
    await GM.deleteValue!(key);
  },
};
