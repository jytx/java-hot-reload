/**
 * @file 假宿主的 Arthas 下载与推送安装（仅开发环境）：版本列表 / 下载 / 本地包库 / 推送安装
 *
 * 行为按实施约定 §5.7 与 §6 模拟，能力签名直接取自契约（HostServices），契约变了这里跟着变：
 * - listArthasVersions：返回示意的官方版本列表；
 * - downloadArthas：分 5 次推送 hr:download 进度，完成后把包加入本地包库；已有同版本的包直接成功；
 * - listLocalPackages：本地包库（初始 3.7.3、4.3.6 两个包）；
 * - pushArthas：逐台串行，已装同版本的服务器跳过，本地没有该版本的包则失败；安装成功后更新这台服务器的
 *   已安装版本，之后 probe 探测到的 arthasVersions 就会包含它，上传过程同样以 hr:download 报进度。
 * 已安装版本表由 mock-host 创建后传入，与探测共享，「推送安装 → 重新探测」在开发环境里才是连贯的。
 */
import type { HostServices, LocalPackage, PushResult } from '../types/host';
import type { ArthasMirror, DownloadStage } from '../types/run';
import { emitDownload } from './mock-emitter';
import { sleep, stepDelayOf, type MockOptions } from './mock-config';
import { MOCK_VERSIONS, compareVersions, createMockPackages, packagePathOf, packageSizeOf } from './mock-data';

/** 假宿主的 Arthas 页能力：与契约同名同签名 */
export type MockArthas = Pick<
  HostServices,
  'listArthasVersions' | 'downloadArthas' | 'listLocalPackages' | 'pushArthas'
>;

/** 下载 / 推送进度分几份推送；最后一份 done 为 true */
const PROGRESS_RATIOS: readonly number[] = [0.2, 0.4, 0.6, 0.8, 1];

/** 版本列表失败（fail=versions）时的错误文案 */
const VERSIONS_ERROR = '获取版本列表失败：请求 https://arthas.aliyun.com/api/versions 超时';

/** 下载失败（fail=download）时的错误文案 */
const DOWNLOAD_ERROR = '下载失败：镜像 aliyun 返回 404，center 与 github 也都失败';

/**
 * 创建假宿主的 Arthas 页能力
 * @param options - 运行选项（场景决定每步耗时，failure 决定在哪一步失败）
 * @param installed - 各服务器已安装的 Arthas 版本（serverId → 版本列表，从新到旧）；推送安装成功后写入这里
 * @returns 与 window.services 同形的四个能力
 */
export const createMockArthas = (options: MockOptions, installed: Map<string, string[]>): MockArthas => {
  const stepDelay = stepDelayOf(options);
  const packages = new Map<string, LocalPackage>(createMockPackages().map((pkg) => [pkg.version, pkg]));

  /** 按份数推送进度：总时长为一步 */
  const reportProgress = async (
    version: string,
    total: number,
    stage: DownloadStage,
    serverId: string | null,
    serverName: string | null,
    mirror: ArthasMirror | null,
  ): Promise<void> => {
    for (const ratio of PROGRESS_RATIOS) {
      await sleep(stepDelay / PROGRESS_RATIOS.length);
      emitDownload({
        version,
        received: Math.round(total * ratio),
        total,
        done: ratio === 1,
        error: null,
        stage,
        serverId,
        serverName,
        mirror,
      });
    }
  };

  const listArthasVersions: MockArthas['listArthasVersions'] = async (_proxy) => {
    await sleep(stepDelay);
    // fail=versions：版本列表拿不到，界面显示错误并给重试
    if (options.failure === 'versions') return { ok: false, versions: [], error: VERSIONS_ERROR };
    return { ok: true, versions: [...MOCK_VERSIONS], error: null };
  };

  const downloadArthas: MockArthas['downloadArthas'] = async (version, mirror, _proxy) => {
    const existing = packages.get(version);
    if (existing !== undefined) return { ok: true, path: existing.path, error: null };
    const total = packageSizeOf(version);
    // fail=download：推一段进度后失败，界面显示错误（进度条停在中途）
    if (options.failure === 'download') {
      await reportProgress(version, total, 'download', null, null, mirror);
      return { ok: false, path: '', error: DOWNLOAD_ERROR };
    }
    await reportProgress(version, total, 'download', null, null, mirror);
    packages.set(version, {
      version,
      path: packagePathOf(version),
      size: total,
      downloadedAt: Date.now(),
    });
    return { ok: true, path: packagePathOf(version), error: null };
  };

  const listLocalPackages: MockArthas['listLocalPackages'] = async () => [...packages.values()];

  const pushArthas: MockArthas['pushArthas'] = async (version, servers) => {
    const results: PushResult[] = [];
    for (const server of servers) {
      const versions = installed.get(server.id) ?? [];
      if (versions.includes(version)) {
        results.push({ serverId: server.id, ok: true, skipped: true, error: null });
        continue;
      }
      const pkg = packages.get(version);
      if (pkg === undefined) {
        results.push({
          serverId: server.id,
          ok: false,
          skipped: false,
          error: `本地包库中没有 ${version} 的完整包，请先下载`,
        });
        continue;
      }
      // 推送进度带上目标服务器：界面据此显示「11.7 / 18.9 MB -> 192.168.1.103」
      await reportProgress(version, pkg.size, 'push', server.id, server.name, null);
      // 安装后 ~/.arthas/lib 下多了一个版本目录；保持从新到旧，与探测时的排序一致
      installed.set(server.id, [...versions, version].sort(compareVersions).reverse());
      results.push({ serverId: server.id, ok: true, skipped: false, error: null });
    }
    return results;
  };

  return { listArthasVersions, downloadArthas, listLocalPackages, pushArthas };
};
