<script setup lang="ts">
/**
 * @file 模块绑定表：模块目录 / 进程特征 / 部署服务器三列 + 每行的「测试匹配」
 *
 * 「测试匹配」对这一行勾选的服务器实跑一次探测，用骨架的 src/core/process-match.ts 筛选：
 * 命中就显示匹配到的进程数，没命中就把该机的 java 进程列出来（照着改特征）。
 * 探测走 useProbe().reprobe：语义就是「现在就去连一次」，不受 60 秒缓存限制；
 * 同时进行中的同一台服务器只连一次（见 match-probe.ts）。
 *
 * 结论的有效性：每条记录都记着测试时的进程特征与勾选的服务器，
 * 用户改了其中之一，界面就把旧结论标成「已过期」（判定见 match-report.ts 的 isMatchRecordStale）。
 */
import { computed, ref } from 'vue';
import type { ModuleBinding, ServerConfig } from '../../types/config';
import { useNav } from '../../composables/useNav';
import { buildServerMatchReport, isMatchRecordStale, type ModuleMatchRecord, type ServerMatchReport } from './match-report';
import { probeServerWithTimeout } from './match-probe';
import ModuleMatchResult from './ModuleMatchResult.vue';

/** 模块行数组：父组件用 v-model:modules 双向绑定 */
const modules = defineModel<ModuleBinding[]>('modules', { required: true });

/** 可选的服务器清单（父组件从 useConfig 取） */
const props = defineProps<{ servers: readonly ServerConfig[] }>();

/** 正在测试的行（模块 id）：同一行重复点时按钮置灰 */
const testingIds = ref<string[]>([]);

/** 各行的匹配记录：模块 id → 记录（记着测试时的特征与勾选，界面据此判断结论是否过期） */
const records = ref<Record<string, ModuleMatchRecord>>({});

/** 某一行是否正在测试 */
const isTesting = (moduleId: string): boolean => testingIds.value.includes(moduleId);

/**
 * 生成一台服务器的失败报告（服务器已被删除、探测抛异常等）
 * @param serverId - 服务器 id
 * @param serverName - 服务器名称
 * @param error - 失败原因
 * @param pattern - 测试时用的进程特征
 * @returns 失败报告
 */
const failedReport = (
  serverId: string,
  serverName: string,
  error: string,
  pattern: string,
): ServerMatchReport => ({
  serverId,
  serverName,
  status: 'failed',
  error,
  pattern,
  matched: [],
  attachable: [],
  blocked: [],
  javaProcesses: [],
});

/** 一行的展示数据：模块行 + 上一次的匹配记录 + 结论是否已过期 */
interface ModuleRowView {
  /** 模块行 */
  readonly module: ModuleBinding;
  /** 上一次的匹配记录；没测过为 null */
  readonly record: ModuleMatchRecord | null;
  /** 结论是否已过期（改了特征或改了勾选的服务器） */
  readonly stale: boolean;
}

/** 每行的展示数据：记录存在且与当前输入对不上时，结论标成过期 */
const rowViews = computed<ModuleRowView[]>(() =>
  modules.value.map((module) => {
    const record = records.value[module.id] ?? null;
    const stale =
      record === null ? false : isMatchRecordStale(record, module.processPattern, module.serverIds);
    return { module, record, stale };
  }),
);

/**
 * 对某一行实跑一次匹配测试
 * @param module - 模块行
 */
const runMatch = async (module: ModuleBinding): Promise<void> => {
  const serverIds = [...module.serverIds];
  const pattern = module.processPattern;
  if (serverIds.length === 0) {
    records.value = {
      ...records.value,
      [module.id]: {
        pattern: pattern.trim(),
        serverIds,
        reports: [failedReport('', '未选择服务器', '请先勾选该模块的部署服务器', pattern)],
      },
    };
    return;
  }
  testingIds.value = [...testingIds.value, module.id];
  try {
    const reports = await Promise.all(
      serverIds.map(async (serverId): Promise<ServerMatchReport> => {
        const server = props.servers.find((item) => item.id === serverId);
        if (server === undefined) {
          return failedReport(serverId, serverId, '服务器已被删除', pattern);
        }
        try {
          const result = await probeServerWithTimeout(server);
          return buildServerMatchReport(server, result, pattern);
        } catch (err) {
          return failedReport(server.id, server.name, err instanceof Error ? err.message : String(err), pattern);
        }
      }),
    );
    records.value = {
      ...records.value,
      [module.id]: { pattern: pattern.trim(), serverIds, reports },
    };
  } finally {
    testingIds.value = testingIds.value.filter((id) => id !== module.id);
  }
};

/**
 * 删除一行模块绑定
 * @param index - 行号
 */
const removeModule = (index: number): void => {
  modules.value = modules.value.filter((_, position) => position !== index);
};

/** 跳到服务器页去添加服务器 */
const { goTo } = useNav();
const gotoServers = (): void => {
  goTo('servers', {});
};
</script>

<template>
  <table class="bind-table">
    <thead>
      <tr>
        <th class="col-module">模块目录</th>
        <th class="col-pattern">进程特征</th>
        <th>部署服务器</th>
        <th class="col-ops"></th>
      </tr>
    </thead>
    <tbody>
      <template v-for="(view, index) in rowViews" :key="view.module.id">
        <tr class="bind-row" :data-module-index="index">
          <td>
            <input
              v-model.trim="view.module.moduleDir"
              class="inp mono"
              data-field="moduleDir"
              placeholder="demo-order"
            />
          </td>
          <td>
            <input
              v-model.trim="view.module.processPattern"
              class="inp mono"
              data-field="processPattern"
              placeholder="java.*demo-order"
            />
          </td>
          <td>
            <span v-if="servers.length === 0" class="muted">
              还没有服务器，
              <button type="button" class="btn mini" data-action="goto-servers" @click="gotoServers">
                去「服务器」页添加
              </button>
            </span>
            <span v-else class="srv-pick">
              <label v-for="server in servers" :key="server.id" class="check">
                <input type="checkbox" v-model="view.module.serverIds" :value="server.id" />
                {{ server.name }}
              </label>
            </span>
          </td>
          <td class="col-ops">
            <button
              type="button"
              class="btn mini"
              data-action="test-match"
              :disabled="isTesting(view.module.id)"
              @click="runMatch(view.module)"
            >
              {{ isTesting(view.module.id) ? '匹配中…' : '测试匹配' }}
            </button>
            <button type="button" class="btn mini danger" data-action="delete-module" @click="removeModule(index)">
              删除
            </button>
          </td>
        </tr>
        <tr v-if="view.record !== null" class="match-row" :data-module-index="index">
          <td colspan="4">
            <ModuleMatchResult :record="view.record" :stale="view.stale" :module-dir="view.module.moduleDir" />
          </td>
        </tr>
      </template>
      <tr v-if="modules.length === 0">
        <td colspan="4" class="muted">还没有模块绑定：点「扫描模块」自动列出，或用「＋ 添加模块」手工添加。</td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
/* 表单里的列宽：模块目录与进程特征给固定宽度，部署服务器列自适应 */
.col-module {
  width: 140px;
}

.col-pattern {
  width: 190px;
}

.col-ops {
  width: 132px;
  white-space: nowrap;
}

/* 操作列里的两个小按钮之间留点缝 */
.col-ops .btn + .btn {
  margin-left: 4px;
}

/* 匹配结果行：紧跟在对应的模块行下面 */
.match-row td {
  padding-top: 0;
  border-top: 0;
}
</style>
