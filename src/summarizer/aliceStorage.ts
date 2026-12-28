export const aliceStorage = {
  async get<T>(key: string): Promise<T | undefined> {
    if (typeof GM_getValue === "function")
      return GM_getValue<T | undefined>(key);
    if (typeof GM === "undefined" || typeof GM.getValue !== "function") {
      throw new Error("GM.getValue unavailable");
    }
    return await GM.getValue<T | undefined>(key);
  },
  async set(key: string, value: any): Promise<void> {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    if (typeof GM === "undefined" || typeof GM.setValue !== "function") {
      throw new Error("GM.setValue unavailable");
    }
    await GM.setValue(key, value);
  },
  async remove(key: string): Promise<void> {
    if (typeof GM_deleteValue === "function") {
      GM_deleteValue(key);
      return;
    }
    if (typeof GM === "undefined" || typeof GM.deleteValue !== "function") {
      throw new Error("GM.deleteValue unavailable");
    }
    await GM.deleteValue(key);
  },
};
