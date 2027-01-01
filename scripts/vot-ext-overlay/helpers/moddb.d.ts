import { BaseHelper } from "./base.js";
import type { MinimalVideoData } from "../types/client.js";
export default class ModDBHelper extends BaseHelper {
    getVideoElement(): HTMLVideoElement | null | undefined;
    getVideoSrc(): string | undefined;
    getPageUrl(url: URL): string;
    getVideoId(url: URL): Promise<string | undefined>;
    getVideoData(videoId: string): Promise<MinimalVideoData | undefined>;
}
