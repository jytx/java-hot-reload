<script setup lang="ts">
/**
 * @file 热更新页步骤 ②：目标节点（各服务器一行，下面列出匹配到的进程）
 *
 * 每台服务器一行：勾选框 + 名称 + 生产环境标记 + 连接状态 + 环境信息；
 * 下面每个匹配到的进程一行：勾选框 + PID + 属主 + 命令行 + 启动时间 + 执行状态。
 * 没匹配到目标进程时，把该机上的 java 进程列出来，方便用户回去改进程特征。
 *
 * 组件只展示与派发：勾选变化抛给 useHotRun，节点状态由上层按 hr:node 事件更新。
 */
import { computed } from 'vue';
import type { ServerConfig } from '../../types/config';
import type { HotNode, ServerProbe } from './hot-rules';
import { formatNodeState, formatStartedAt, nodeStateToneOf, serverStateOf } from './hot-format';

/** 组件的属性 */
export interface NodePickerProps {
  /** 是否已经选择 Java 文件；未选时与确实无服务器是两种不同空态 */
  readonly hasFile: boolean;
  /** 各服务器的探测结果 */
  readonly probes: readonly ServerProbe[];
  /** 目标节点 */
  readonly nodes: readonly HotNode[];
  /** 全部服务器（取名称与环境标记） */
  readonly servers: readonly ServerConfig[];
  /** 是否正在探测 */
  readonly probing: boolean;
  /** 是否锁定节点勾选（探测或执行期间） */
  readonly disabled: boolean;
}

const props = defineProps<NodePickerProps>();

/** 勾选变化交给上层处理 */
const emit = defineEmits<{
  toggleNode: [serverId: string, pid: number];
  toggleServer: [serverId: string];
}>();

/**
 * 某台服务器的配置
 * @param serverId - 服务器 id
 * @returns 服务器配置；找不到时为 null
 */
const serverOf = (serverId: string): ServerConfig | null =>
  props.servers.find((server) => server.id === serverId) ?? null;

/**
 * 某台服务器下的节点
 * @param serverId - 服务器 id
 * @returns 节点列表
 */
const nodesOf = (serverId: string): HotNode[] =>
  props.nodes.filter((node) => node.target.serverId === serverId);

/**
 * 某台服务器下的节点是否全部勾选
 * @param serverId - 服务器 id
 * @returns 是否全部勾上
 */
const allCheckedOf = (serverId: string): boolean => {
  const related = nodesOf(serverId);
  return related.length > 0 && related.every((node) => node.selected);
};

/**
 * 某台服务器的环境摘要（Arthas 与 Java 版本）
 * @param probe - 探测结果
 * @returns 摘要文字
 */
const envSummaryOf = (probe: ServerProbe): string => {
  if (probe.status !== 'ok' || probe.env === null) return '';
  const env = probe.env;
  const arthas = env.arthasVersions.length === 0 ? '未装 Arthas' : `Arthas ${env.arthasVersions.join('、')}`;
  const java = env.javaVersion === null ? 'Java 未知' : `Java ${env.javaVersion}`;
  return `${arthas} · ${java}`;
};

/**
 * 某台服务器是否已经出过执行结果（有结果就显示结果徽标，不再显示连接状态）
 * @param serverId - 服务器 id
 * @returns 是否已有结果
 */
const hasResultOf = (serverId: string): boolean =>
  nodesOf(serverId).some((node) => node.status !== 'pending');

/** 节点总数 */
const nodeCount = computed(() => props.nodes.length);

/** 没有探测结果时的空态：未选文件与确实没有服务器必须分开，避免误导用户 */
const emptyText = computed((): string => {
  if (props.probing) return '正在探测目标进程…';
  if (!props.hasFile) return '尚未选择文件';
  return '还没有可探测的服务器';
});
</script>

<template>
  <div v-if="props.probes.length === 0" class="card center">
    {{ emptyText }}
  </div>

  <div v-else class="card nodes">
    <template v-for="probe in props.probes" :key="probe.serverId">
      <!-- 服务器行 -->
      <div class="srv" :data-server-id="probe.serverId">
        <label class="check">
          <input
            type="checkbox"
            :checked="allCheckedOf(probe.serverId)"
            :disabled="props.disabled || nodesOf(probe.serverId).length === 0"
            @change="emit('toggleServer', probe.serverId)"
          />
          <span class="ellipsis">{{ serverOf(probe.serverId)?.name ?? probe.serverId }}</span>
          <span v-if="serverOf(probe.serverId)?.env === 'prod'" class="badge danger">生产环境</span>
        </label>
        <span v-if="probe.status === 'error'" class="danger-text ellipsis">
          连接失败：{{ probe.error }}
        </span>
        <span v-else-if="hasResultOf(probe.serverId)" class="badge" :class="serverStateOf(nodesOf(probe.serverId)).tone">
          {{ serverStateOf(nodesOf(probe.serverId)).label }}
        </span>
        <span v-else-if="probe.status === 'pending'" class="muted">正在探测…</span>
        <span v-else class="ok-text">连接正常</span>
        <span class="muted ellipsis">{{ envSummaryOf(probe) }}</span>
      </div>

      <!-- 节点行 -->
      <div
        v-for="node in nodesOf(probe.serverId)"
        :key="node.target.pid"
        class="node"
        :data-pid="node.target.pid"
        :class="{ unchecked: !node.selected, running: node.status === 'running' }"
      >
        <label class="check">
          <input
            type="checkbox"
            :checked="node.selected"
            :disabled="props.disabled"
            @change="emit('toggleNode', node.target.serverId, node.target.pid)"
          />
          <span class="mono">PID {{ node.target.pid }}</span>
        </label>
        <span class="muted">{{ node.target.user }}</span>
        <code class="node-cmd" :title="node.target.command">{{ node.target.command }}</code>
        <span class="node-started" :title="node.target.startedAt">{{ formatStartedAt(node.target.startedAt) }}</span>
        <span class="node-state">
          <i v-if="nodeStateToneOf(node.status) !== 'idle'" class="dot" :class="nodeStateToneOf(node.status)" />
          <span
            class="node-state-text"
            :class="node.status === 'ok' ? 'ok-text' : node.status === 'failed' ? 'danger-text' : 'faint'"
            :title="node.message"
          >
            {{ formatNodeState(node) }}
          </span>
        </span>
      </div>

      <!-- 没匹配到目标进程时，列出该机的 java 进程，帮用户回去改进程特征 -->
      <div v-if="nodesOf(probe.serverId).length === 0 && probe.processes.length > 0" class="proc-list">
        <div class="proc-list-title">该机的 java 进程（进程特征没匹配上，可据此修正）</div>
        <div v-for="proc in probe.processes" :key="proc.pid" class="proc-list-item">
          <span class="proc-list-pid">{{ proc.pid }}</span>
          <span>{{ proc.user }}</span>
          <span class="proc-list-cmd" :title="proc.command">{{ proc.command }}</span>
        </div>
      </div>
    </template>
  </div>

  <p v-if="nodeCount === 0 && props.probes.length > 0" class="faint">
    没有匹配到目标进程，请检查项目页的进程特征
  </p>
</template>

<style scoped>
/* 服务器行：名称列要放得下名称与「生产环境」标记；状态列占满剩余空间，环境信息靠右且可截断 */
.srv {
  grid-template-columns: 190px minmax(0, 1fr) auto;
}
.srv .check {
  overflow: hidden;
}
.srv .badge {
  flex-shrink: 0;
}
/* 状态徽标按内容宽度显示且不截断：「N 个未执行」是失败摘要的一部分，必须完整可见 */
.srv > .badge {
  justify-self: start;
  max-width: 100%;
  display: block;
}
/* 环境信息只占内容所需宽度，过长时仍由 .ellipsis 截断，把空间让给完整的状态摘要 */
.srv > .muted.ellipsis {
  max-width: 230px;
  justify-self: end;
}
/* 进程清单缩进到节点行的位置 */
.proc-list {
  margin-left: 22px;
}
/* 状态文字超出列宽时截断，不能压到「启动时间」那一列上 */
.node-state {
  width: 100%;
  justify-content: flex-end;
  overflow: hidden;
}
.node-state-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
</style>
