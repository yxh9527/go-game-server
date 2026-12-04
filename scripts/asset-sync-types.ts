export interface AssetDownloadResponse {
  readonly ok: boolean;
  readonly status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export type AssetFetcher = (
  url: URL,
  options: { redirect?: "follow"; signal: AbortSignal },
) => Promise<AssetDownloadResponse>;
export interface AssetSyncError {
  code?: unknown;
  message?: unknown;
}
export interface AssetSyncOptions {
  source?: string | URL;
  audit?: boolean;
}
export interface DownloadAssetOptions extends AssetSyncOptions {
  fetcher?: AssetFetcher;
  onProgress?: (file: string) => void;
}
export interface HallCardSyncOptions extends DownloadAssetOptions {
  root?: string;
  includeRoomTiles?: boolean;
}
export interface ClientAssetSyncOptions extends DownloadAssetOptions {
  root: string;
  bundles?: readonly string[];
  all?: boolean;
}
export interface ClientAssetCliOptions extends Omit<ClientAssetSyncOptions, "bundles"> {
  version: string;
  bundles?: string[];
}
export interface AssetSyncReport {
  outputDirectory: string;
  existing: number;
  downloaded: string[];
  missing: string[];
  errors: string[];
}
export interface HallCardSyncReport extends AssetSyncReport {
  expected: number;
}
export interface ClientAssetSyncReport extends AssetSyncReport {
  checkedBundles: string[];
}
export interface UserCenterSyncReport {
  expected: number;
  existing: number;
  downloaded: string[];
  missing: string[];
  errors: { path: string; error: unknown }[];
}
export type CocosAssetId = string | number;
/** The original manifest's consumed fields. Parsing and format checks stay in
 * the synchronizer; this view does not validate arbitrary remote JSON. */
export interface CocosBundleConfig {
  name?: unknown;
  importBase?: unknown;
  nativeBase?: unknown;
  isZip?: unknown;
  encrypted?: unknown;
  uuids?: readonly unknown[];
  deps?: readonly string[];
  packs?: Readonly<Record<string, readonly CocosAssetId[]>>;
  versions?: { import?: readonly CocosAssetId[]; native?: readonly CocosAssetId[] };
}
/** Views into the existing texture/font serialized layouts, including mixed
 * array packs. They preserve the original metadata interpretation. */
export interface CocosNativeView {
  type?: unknown;
  data: string;
  __type__?: unknown;
  _native?: unknown;
  0?: readonly unknown[];
  1?: readonly number[];
  3?: readonly unknown[];
  5?: readonly CocosNativeView[];
}
