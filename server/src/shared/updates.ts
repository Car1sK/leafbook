export type UpdateSource = 'github' | 'mirror';

export interface UpdateAsset {
  filename: string;
  format: 'exe' | 'pkg' | 'deb' | 'rpm';
  size: number;
  /** GitHub 提供的 SHA-256，64 位小写十六进制。 */
  sha256: string;
}

/** GET /api/updates 只读本地状态。POST /api/updates/check 成功时返回相同结构。 */
export interface UpdateStatus {
  currentVersion: string;
  platform: string;
  arch: string;
  /** 版本均不带 v。未成功检查时，latestVersion 和 checkedAt 为 null。 */
  latestVersion: string | null;
  checkedAt: string | null;
  updateAvailable: boolean;
  githubReleaseUrl: string;
  summary: string;
  /** 仅列出适合本机且可校验的新版安装包。为空时仍可打开官方发布页。 */
  assets: UpdateAsset[];
}

/** 两个 POST 都要设置 x-leafbook-update 为对应动作 check 或 download。 */
export interface UpdateDownloadRequest {
  version: string;
  filename: string;
  source: UpdateSource;
}
