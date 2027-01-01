import type { MinimalVideoData } from "../types/client.js";
import type { BaseHelperOpts } from "../types/helpers/base.js";
import type { ServiceConf } from "../types/service.js";
import { BaseHelper } from "./base.js";

export declare const UMP_RUNTIME_GLOBAL_KEY = "__VOT_UMP_CONFIG__";

export type UmpHelperOpts<T extends ServiceConf = ServiceConf> = BaseHelperOpts<T> & {
    umpBaseUrl?: string;
    proxyOrigin?: string;
    umpTransportFetch?: typeof fetch;
};

export type UmpRequestOptions = {
    umpBaseUrl?: string;
    proxyOrigin?: string;
    timeoutMs?: number;
    retries?: number;
    baseDelayMs?: number;
    cacheTtlMs?: number;
    signal?: AbortSignal;
    transportFetch?: typeof fetch;
    throwOnError?: boolean;
    expectedPathname?: string;
    pathnamePattern?: RegExp;
};

export type UmpRegistrationInput = {
    site?: string;
    videoId?: string | number;
    pageUrl?: string;
    mediaUrl?: string;
    manifestUrl?: string;
    url?: string;
    format?: "auto" | "mp4" | "m4a" | "hls" | "dash";
    fallbacks?: string[];
    metadata?: Record<string, unknown>;
    extraFields?: Record<string, unknown>;
    legacyEndpoint?: string;
    legacyPayload?: Record<string, unknown>;
    expectedPathname?: string;
    pathnamePattern?: RegExp;
    cacheKey?: string;
    validateResponse?: (data: Record<string, unknown>, verifiedUrl: string) => boolean;
};

export declare function normalizeUmpOrigin(raw?: string | null): string | undefined;
export declare function resolveUmpOrigin(opts?: UmpRequestOptions): string | undefined;
export declare function verifyUmpMediaUrl(mediaUrl: string, siteId?: string, opts?: UmpRequestOptions): string | undefined;
export declare function isUmpMediaUrl(value: string | null | undefined, siteId?: string, opts?: UmpRequestOptions): boolean;
export declare function clearHelperUmpCaches(): void;
export declare function umpHttpJson(url: string, options?: Record<string, unknown>): Promise<{
    status: number;
    data: Record<string, unknown> | null;
    responseText: string;
}>;
export declare function discoverUmpCapabilities(opts?: UmpRequestOptions): Promise<Record<string, unknown> | null>;
export declare function getUmpAdapterCapability(siteId: string, opts?: UmpRequestOptions): Promise<Record<string, unknown> | null>;
export declare function registerUmpMedia(request: UmpRegistrationInput, opts?: UmpRequestOptions): Promise<{
    mediaUrl: string;
    data: Record<string, unknown>;
} | undefined>;

export declare class UmpHelper extends BaseHelper {
    siteId: string;
    umpBaseUrl?: string;
    umpTransportFetch?: typeof fetch;
    constructor(opts?: UmpHelperOpts);
    getUmpOptions(overrides?: UmpRequestOptions): UmpRequestOptions;
    getUmpOrigin(): string | undefined;
    isOwnUmpMediaUrl(value: string | null | undefined, siteId?: string): boolean;
    discoverUmpCapabilities(overrides?: UmpRequestOptions): Promise<Record<string, unknown> | null>;
    getAdapterCapability(siteId?: string, overrides?: UmpRequestOptions): Promise<Record<string, unknown> | null>;
    registerUmp(request: UmpRegistrationInput, overrides?: UmpRequestOptions): Promise<string | undefined>;
    registerUmpDetailed(request: UmpRegistrationInput, overrides?: UmpRequestOptions): Promise<{
        mediaUrl: string;
        data: Record<string, unknown>;
    } | undefined>;
    resolveUmpSource(videoId: string): Promise<Record<string, unknown> | undefined>;
    getVideoData(videoId: string): Promise<MinimalVideoData | undefined>;
}
