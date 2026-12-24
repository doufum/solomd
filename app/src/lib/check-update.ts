import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import { IS_APP_STORE_BUILD } from './app-build';

/**
 * 自用 Fork 更新检查与安装包直链协议（指向 doufum/solomd Releases）。
 * 跳过上游 solomd.app 代理与 Gitee 镜像，避免误将自用 Pele 二开版覆盖回官方原版。
 */

const GITHUB_RELEASE_API_URL = 'https://api.github.com/repos/doufum/solomd/releases/latest';
const RELEASES_PAGE = 'https://github.com/doufum/solomd/releases';

export interface UpdateResult {
  current: string;
  latest: string | null;
  hasUpdate: boolean;
  url: string;
  /** True when no source could be reached. UI should show
   *  "couldn't check" rather than "up to date". */
  error: boolean;
}

export interface UpdateProgressPayload {
  version: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
  source: string;
}

/** #896 — Outcome written by the Windows update helper before relaunching. */
export interface UpdateOutcome {
  status: 'success' | 'cancelled' | 'failed' | string;
  exit_code: number;
  version?: string | null;
  detail?: string | null;
}

export async function takeUpdateOutcome(): Promise<UpdateOutcome | null> {
  try {
    return await invoke<UpdateOutcome | null>('take_update_outcome');
  } catch {
    return null;
  }
}

/** Returns semver comparison: 1 if a > b, -1 if a < b, 0 if equal */
function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(Number);
  const pb = b.replace(/^v/, '').split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

const MAS_BUILD = import.meta.env.VITE_MAS_BUILD === '1' || IS_APP_STORE_BUILD;

export const isMasBuild = (): boolean => MAS_BUILD;

let cachedIsChina: boolean | null = null;

function isChinaByLocaleOrTimezone(): boolean {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (
      tz === 'Asia/Shanghai' ||
      tz === 'Asia/Chongqing' ||
      tz === 'Asia/Urumqi' ||
      tz === 'Asia/Harbin'
    ) {
      return true;
    }
  } catch {}
  try {
    if (typeof navigator !== 'undefined' && /^zh[-_]?cn$/i.test(navigator.language || '')) {
      return true;
    }
  } catch {}
  return false;
}

/**
 * Detect whether the current visitor is in mainland China (CN).
 * Checks Cloudflare edge trace (`loc=CN`) first, falling back to
 * system timezone (`Asia/Shanghai`) and locale (`zh-CN`).
 */
export async function detectVisitorIsChina(): Promise<boolean> {
  if (cachedIsChina !== null) return cachedIsChina;
  for (const traceUrl of [
    'https://solomd.app/cdn-cgi/trace',
    'https://www.cloudflare.com/cdn-cgi/trace',
  ]) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 2500);
      const res = await fetch(traceUrl, { cache: 'no-store', signal: ctl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const text = await res.text();
        const locLine = text
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l.startsWith('loc='));
        if (locLine) {
          cachedIsChina = locLine === 'loc=CN';
          return cachedIsChina;
        }
      }
    } catch {
      /* try next */
    }
  }
  cachedIsChina = isChinaByLocaleOrTimezone();
  return cachedIsChina;
}

async function fetchFromGitHubDirect(): Promise<{ tag: string; url: string } | null> {
  try {
    const res = await fetch(GITHUB_RELEASE_API_URL, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = (await res.json()) as { tag_name?: string; html_url?: string };
    const tag = (data.tag_name || '').replace(/^v/, '');
    if (!tag) return null;
    return { tag, url: data.html_url || RELEASES_PAGE };
  } catch {
    return null;
  }
}

export async function checkForUpdate(): Promise<UpdateResult> {
  const current = await getVersion().catch(() => '0.0.0');
  if (MAS_BUILD) {
    return { current, latest: null, hasUpdate: false, url: '', error: false };
  }

  // 直接检查自用 Fork 仓库（doufum/solomd）的 GitHub Releases
  const info = await fetchFromGitHubDirect();

  if (!info) {
    return {
      current,
      latest: null,
      hasUpdate: false,
      url: RELEASES_PAGE,
      error: true,
    };
  }

  const hasUpdate = compareSemver(info.tag, current) > 0;
  return {
    current,
    latest: info.tag,
    hasUpdate,
    url: info.url,
    error: false,
  };
}

/**
 * 安装包直链失败时打开自用 Fork 的 GitHub Release 页面。
 */
export async function openReleaseUrl(_url: string, version?: string | null): Promise<void> {
  try {
    const cleanVer = (version || '').trim().replace(/^v/, '');
    const target = cleanVer
      ? `${RELEASES_PAGE}/tag/v${cleanVer}`
      : RELEASES_PAGE;
    await openUrl(target);
  } catch {
    /* ignore */
  }
}

let activeUpdateDownload = false;

/**
 * Directly download the platform installer (`.msi` on Windows, `.dmg` on macOS,
 * `.AppImage` on Linux) from Gitee (when in China) or GitHub (with automatic
 * cross-mirror fallback) and launch the installer immediately.
 */
export async function downloadAndInstallUpdate(
  version: string,
  onProgress?: (p: UpdateProgressPayload) => void,
  opts?: { autoRelaunch?: boolean },
): Promise<boolean | 'portable' | 'cancelled'> {
  if (activeUpdateDownload) return false;
  activeUpdateDownload = true;
  let unlisten: (() => void) | null = null;
  try {
    const preferCn = await detectVisitorIsChina();
    if (onProgress) {
      unlisten = await listen<UpdateProgressPayload>('solomd://update-progress', (ev) => {
        onProgress(ev.payload);
      });
    }
    const res = await invoke<string>('download_and_install_update', {
      version,
      preferCn,
      autoRelaunch: opts?.autoRelaunch ?? true,
    });
    return typeof res === 'string' && res.startsWith('portable:') ? 'portable' : true;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // #896 — An explicit cancel is not a failure: don't launch a browser tab.
    if (/cancelled/i.test(msg)) return 'cancelled';
    await openReleaseUrl('', version);
    return false;
  } finally {
    if (unlisten) {
      try {
        unlisten();
      } catch {}
    }
    activeUpdateDownload = false;
  }
}

/** Store the last-checked timestamp so we don't spam GitHub on every launch. */
const LS_KEY = 'solomd.update.last-check';
const CHECK_INTERVAL = 24 * 3600 * 1000; // 24 hours

export async function checkForUpdateOnStartup(): Promise<UpdateResult | null> {
  if (MAS_BUILD) return null;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const ts = Number(raw);
      if (Date.now() - ts < CHECK_INTERVAL) return null;
    }
  } catch {}
  const result = await checkForUpdate();
  // Only stamp the cache when the check actually succeeded — failed
  // checks shouldn't lock us out for 24 h.
  if (!result.error) {
    try {
      localStorage.setItem(LS_KEY, String(Date.now()));
    } catch {}
  }
  return result;
}
