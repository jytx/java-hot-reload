<script setup lang="ts">
/**
 * @file 模块行的匹配结果：过期提示 + 各服务器的结论
 *
 * 结论过期（改了进程特征或改了勾选的服务器）时不显示绿色的匹配结论，
 * 改成灰色的「上次测试：…」，并在上面给一条提示，避免用户把旧结论当成已验证。
 */
import type { ModuleMatchRecord } from './match-report';

/** 匹配结果组件的属性 */
export interface ModuleMatchResultProps {
  /** 这一行的匹配记录 */
  record: ModuleMatchRecord;
  /** 结论是否已过期 */
  stale: boolean;
  /** 所属模块的目录（结果行跨整行，要标明是哪一行） */
  moduleDir: string;
}

const props = defineProps<ModuleMatchResultProps>();
</script>

<template>
  <div>
    <p v-if="props.stale" class="match-stale" data-role="match-stale">
      进程特征或部署服务器已改动，下面的结论已经过期，请重新「测试匹配」
    </p>
    <div v-for="report in props.record.reports" :key="report.serverId" class="match-item">
      <div class="match-head">
        <span
          class="dot"
          :class="
            report.status === 'matched' ? 'ok' : report.status === 'unmatched' ? 'skip' : 'fail'
          "
        />
        <span class="match-module">{{ props.moduleDir }}</span>
        <span class="match-server">{{ report.serverName }}</span>
        <span v-if="report.status === 'matched'" :class="props.stale ? 'muted' : 'ok-text'">
          {{ props.stale ? '上次测试：' : '' }}匹配到 {{ report.matched.length }} 个进程
        </span>
        <span v-else-if="report.status === 'blocked'" class="danger-text">
          匹配到 {{ report.matched.length }} 个进程，但都无法 attach
        </span>
        <span v-else-if="report.status === 'unmatched'" :class="props.stale ? 'muted' : 'warn-text'">
          {{ props.stale ? '上次测试：未匹配到进程' : '未匹配到进程' }}
        </span>
        <span v-else class="danger-text">匹配失败</span>
      </div>
      <p class="match-pattern">测试时的进程特征：<code>{{ report.pattern }}</code></p>
      <p v-if="report.status === 'failed'" class="danger-text match-error">{{ report.error }}</p>
      <p v-else-if="report.blocked.length > 0" class="warn-text match-error">
        其中 {{ report.blocked.length }} 个无法 attach：{{ report.blocked[0]?.reason }}
      </p>
      <div v-if="report.status === 'matched' || report.status === 'blocked'" class="proc-list">
        <div class="proc-list-title">匹配到的进程</div>
        <div v-for="proc in report.matched" :key="proc.pid" class="proc-list-item">
          <span class="proc-list-pid">{{ proc.pid }}</span>
          <span>{{ proc.user }}</span>
          <span class="proc-list-cmd" :title="proc.command">{{ proc.command }}</span>
        </div>
      </div>
      <div v-else-if="report.status === 'unmatched'" class="proc-list">
        <div class="proc-list-title">该机的 Java 进程（照着它修正进程特征）</div>
        <div v-for="proc in report.javaProcesses" :key="proc.pid" class="proc-list-item">
          <span class="proc-list-pid">{{ proc.pid }}</span>
          <span>{{ proc.user }}</span>
          <span class="proc-list-cmd" :title="proc.command">{{ proc.command }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.match-item + .match-item {
  margin-top: 6px;
}

.match-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  padding: 2px 0;
}

.match-server {
  font-weight: 600;
}

/* 结果行里标出是哪个模块：结果行跨整行，光看服务器名分不清是哪一行 */
.match-module {
  color: var(--muted);
  font-family: var(--mono);
}

/* 测试时用的特征：结论过期时靠它判断「当时测的是哪一条」 */
.match-pattern {
  font-size: 11px;
  color: var(--muted);
  margin: 1px 0 2px;
}

/* 结论过期的提示 */
.match-stale {
  font-size: 12px;
  color: var(--warn);
  margin: 2px 0 4px;
}

.match-error {
  margin: 2px 0 0;
  font-size: 12px;
  word-break: break-all;
}
</style>
