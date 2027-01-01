import { UmpHelper } from "./ump.js";
export declare function parseCloudMailRuManifest(value?: string): { url: string; id: string } | undefined;
export declare function resolveCloudMailRuPublicManifest(html: string, publicUrl: string): string | undefined;
export default class CloudMailRuHelper extends UmpHelper {}
