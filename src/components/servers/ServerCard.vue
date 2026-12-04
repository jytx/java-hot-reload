<script setup lang="ts">
/**
 * @file 服务器卡片：名称、连接地址、环境与认证徽标、探测结果（Arthas / Java / boot）、部署模块与操作按钮
 *
 * 展示逻辑都在 server-view.ts 与 probe-view.ts 两个纯函数模块里，本组件只负责把结果摆到界面上；
 * 所有动作通过事件抛给父组件（ServersPanel）处理，组件本身不改任何全局状态。
 */
import { computed } from 'vue';
import type { ServerConfig } from '../../types/config';
import type { ProbeSnapshot } from '../../composables/useProbe';
import { authLabelOf, deployedModuleTextOf, endpointOf, envBadgeOf, formatClock } from './server-view';
import { needArthasInstall, probeStatusTextOf, probeStatusToneOf, probeZonesOf, toneClassOf } from './probe-view';

const props = defineProps<{
  /** 这张卡片对应的服务器 */
  server: ServerConfig;
  /** 最近一次探测的结果；没探测过时为 null */
  snapshot: ProbeSnapshot | null;
  /** 是否正在探测 */
  probing: boolean;
  /** 最近一次探测的错误信息（空串表示没有错误） */
  error: string;
  /** 这台服务器上部署的模块标签 */
  moduleLabels: readonly string[];
}>();

const emit = defineEmits<{
  /** 点「探测」：走缓存，60 秒内不重复连服务器 */
  probe: [server: ServerConfig];
  /** 点「重新探测」：强制再连一次 */
  reprobe: [server: ServerConfig];
  /** 点「编辑」 */
  edit: [server: ServerConfig];
  /** 点「删除」：父组件弹二次确认 */
  remove: [server: ServerConfig];
  /** 点「安装」：跳到 Arthas 页并预选这台服务器 */
  install: [server: ServerConfig];
}>();

const endpoint = computed(() => endpointOf(props.server));
const envBadge = computed(() => envBadgeOf(props.server.env));
const authLabel = computed(() => authLabelOf(props.server.authType));
const zones = computed(() => probeZonesOf(props.snapshot, props.server));
const statusText = computed(() => probeStatusTextOf(props.snapshot, props.error));
const statusTone = computed(() => probeStatusToneOf(props.snapshot, props.error));
const probeTime = computed(() => (props.snapshot === null ? '' : formatClock(props.snapshot.at)));
const moduleText = computed(() => deployedModuleTextOf(props.moduleLabels));
/** 要用的版本这台机器上没有：给「安装」入口 */
const showInstall = computed(() => needArthasInstall(props.snapshot?.env ?? null, props.server));
/** 开了提交前对比的服务器：提醒热更新前会再弹一次确认（只在这台机器真绑了模块时说） */
const showCompareNote = computed(() => props.server.compareBeforeApply && props.moduleLabels.length > 0);
</script>

<template>
  <section class="card srv-card" :data-server-id="props.server.id">
    <div class="card-head">
      <strong class="card-name">{{ props.server.name }}</strong>
      <code class="muted">{{ endpoint }}</code>
      <span v-if="envBadge !== null" class="badge" :class="envBadge.tone">{{ envBadge.text }}</span>
      <span class="badge">{{ authLabel }}</span>
      <span class="grow"></span>
      <button
        type="button"
        class="btn"
        data-action="probe"
        :disabled="props.probing"
        @click="emit('probe', props.server)"
      >
        {{ props.probing ? '探测中…' : '探测' }}
      </button>
      <button type="button" class="btn" data-action="edit" @click="emit('edit', props.server)">编辑</button>
      <button type="button" class="btn danger" data-action="remove" @click="emit('remove', props.server)">
        删除
      </button>
    </div>

    <div class="card-body">
      <span class="zone" data-role="zone-arthas">
        <b :class="toneClassOf(zones.arthas.tone)">{{ zones.arthas.label }}</b>{{ zones.arthas.value }}
        <!-- 要用的版本这台机器上没有：给「安装」入口，跳到 Arthas 页并预选这台服务器 -->
        <button
          v-if="showInstall"
          type="button"
          class="btn mini"
          data-action="install"
          @click="emit('install', props.server)"
        >
          安装
        </button>
      </span>
      <span class="zone" data-role="zone-java">
        <b :class="toneClassOf(zones.java.tone)">{{ zones.java.label }}</b>{{ zones.java.value }}
      </span>
      <span class="zone" data-role="zone-boot">
        <b :class="toneClassOf(zones.boot.tone)">{{ zones.boot.label }}</b><code>{{ zones.boot.value }}</code>
      </span>
    </div>

    <!-- 版本对不上：热更新会失败，写清楚原因 -->
    <p v-if="zones.arthas.warning" class="warn-note" data-role="arthas-warning">{{ zones.arthas.warning }}</p>
    <!-- 开了提交前对比的服务器：提醒热更新前会再弹一次确认（只在这台机器真绑了模块时说） -->
    <p v-if="showCompareNote" class="prod-note danger-text">部署了节点，热更新前会再弹一次确认</p>

    <div class="card-foot">
      <span>上传目录 <code>{{ props.server.remoteWorkDir }}</code></span>
      <span>部署模块　{{ moduleText }}</span>
      <span class="grow"></span>
      <span :class="statusTone === 'danger' ? 'danger-text' : 'faint'" data-role="probe-status">
        {{ props.probing ? '探测中…（最长 60 秒）' : props.snapshot === null ? statusText : `上次探测 ${probeTime}，${statusText}` }}
      </span>
      <button
        v-if="props.snapshot !== null"
        type="button"
        class="btn mini"
        data-action="reprobe"
        :disabled="props.probing"
        @click="emit('reprobe', props.server)"
      >
        重新探测
      </button>
    </div>
  </section>
</template>

<style scoped>
/* 全局样式里的 .zone b 颜色比 .ok-text 这类工具类更具体（0,1,1 对 0,1,0），
   在这里补回色调，否则状态框里的图标与文字始终是默认的深色 */
.zone b.ok-text {
  color: var(--ok);
}
.zone b.warn-text {
  color: var(--warn);
}
.zone b.danger-text {
  color: var(--danger);
}
.zone b.muted {
  color: var(--muted);
}

/* 生产环境的提醒：单独一行，不挤在脚注那一行里 */
.prod-note {
  margin: 6px 0 0;
  font-size: 12px;
}

/* 版本对不上的提醒：同样单独一行 */
.warn-note {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--warn);
}
</style>
