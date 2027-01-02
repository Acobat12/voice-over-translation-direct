import type { BriefProvider } from "./aiPipeline";

export type ProviderTabStatus =
  | "service"
  | "sign-in"
  | "consent"
  | "closed"
  | "other";
export type ProviderTabAction =
  | "open"
  | "close"
  | "focus"
  | "status"
  | "resume";
type ProviderTabResult = { status?: ProviderTabStatus; hasJob?: boolean };

declare function GM_openInTab(
  url: string,
  options: { active: boolean; insert: boolean },
): { close(): void; closed?: boolean };

export function providerJobUrl(provider: BriefProvider, job: string): string {
  return provider === "alice"
    ? `https://alice.yandex.ru/#votjob=${job}`
    : `https://gemini.google.com/app#votsetup=${job}`;
}

export function createProviderTab(provider: BriefProvider, job: string) {
  const native = (
    globalThis as {
      __votProviderTabs?: (
        provider: BriefProvider,
        job: string,
        action: ProviderTabAction,
        active?: boolean,
      ) => Promise<ProviderTabResult>;
    }
  ).__votProviderTabs;
  let tab: ReturnType<typeof GM_openInTab> | undefined;
  return {
    async open(active: boolean) {
      if (native) await native(provider, job, "open", active);
      else if (typeof GM_openInTab === "function") {
        tab = GM_openInTab(providerJobUrl(provider, job), {
          active,
          insert: true,
        });
      } else {
        throw new Error("AI provider tab API unavailable");
      }
    },
    async close() {
      if (native) await native(provider, job, "close");
      else tab?.close();
    },
    async focus() {
      if (native) await native(provider, job, "focus");
      else if (tab && !tab.closed && typeof GM_openInTab === "function") {
        const old = tab;
        tab = GM_openInTab(providerJobUrl(provider, job), {
          active: true,
          insert: true,
        });
        old.close();
      }
    },
    async resume() {
      await native?.(provider, job, "resume");
    },
    async status() {
      if (native) return await native(provider, job, "status");
      return tab?.closed ? { status: "closed" as const } : {};
    },
  };
}
