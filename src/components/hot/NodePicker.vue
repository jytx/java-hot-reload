<script setup lang="ts">
/**
 * @file 热更新页步骤 ②：目标节点（先列服务器，勾选哪台才探测哪台）
 *
 * 选完文件不会自动去连服务器：先把模块绑定的服务器列出来（那是本地配置，不用连），
 * 用户勾选哪台才探测哪台 —— 大多数时候只想动生产那几台，没必要每回都把所有机器连一遍。
 *
 * 每台服务器一行：勾选框 + 名称 + 环境标记 + 探测状态 + 环境信息；
 * 探测之后，下面每个匹配到的进程一行：勾选框 + PID + 属主 + 命令行 + 启动时间 + 执行状态。
 * 没匹配到目标进程时，把该机上的 java 进程列出来，方便用户回去改进程特征。
 *
 * 节点行里的命令行是截断的（启动参数动辄上千字），点节点行可以打开详情弹窗，
 * 把这个节点的原始信息完整摊开：属主、启动时间、telnet 端口、匹配特征、完整命令行。
 *
 * 组件只展示与派发：勾选变化抛给 useHotRun，节点状态由上层按 hr:node 事件更新。
 */
import { computed, ref, watch } from 'vue';
import type { ServerConfig } from '../../types/config';
import type { ProbeProcess } from '../../types/probe';
import type { HotNode, ServerProbe } from './hot-rules';
import { formatNodeState, formatStartedAt, nodeStateToneOf, serverStateOf } from './hot-format';
import NodeDetailDialog from './dialogs/NodeDetailDialog.vue';

/** 组件的属性 */
export interface NodePickerProps {
  /** 是否已经选择 Java 文件；未选时与确实无服务器是两种不同空态 */
  readonly hasFile: boolean;
  /** 模块绑定的服务器（还没探测的也在列里） */
  readonly servers: readonly ServerConfig[];
  /** 用户勾选、要探测并纳入热更的服务器 id */
  readonly selectedServerIds: readonly string[];
  /** 各服务器的探测结果（只含已探测的服务器） */
  readonly probes: readonly ServerProbe[];
  /** 目标节点 */
  readonly nodes: readonly HotNode[];
  /** 是否正在探测 */
  readonly probing: boolean;
  /** 是否锁定节点勾选（探测或执行期间） */
  readonly disabled: boolean;
  /** 模块绑定里的进程特征：程序就是按它把节点挑出来的，详情里要显示 */
  readonly processPattern: string;
}

const props = defineProps<NodePickerProps>();

/** 勾选变化交给上层处理 */
const emit = defineEmits<{
  toggleNode: [serverId: string, pid: number];
  toggleServer: [serverId: string];
}>();

/** 正在查看详情的节点；null 表示没打开详情 */
const detailNode = ref<HotNode | null>(null);

/**
 * 某台服务器的探测结果
 * @param serverId - 服务器 id
 * @returns 探测结果；还没探测过是 undefined
 */
const probeOf = (serverId: string): ServerProbe | undefined =>
  props.probes.find((item) => item.serverId === serverId);

/**
 * 某台服务器上其它没被选中的 java 进程：进程特征写窄了时，靠它看出漏了谁
 * @param serverId - 服务器 id
 * @returns 进程列表
 */
const siblingProcessesOf = (serverId: string): ProbeProcess[] => {
  const probe = probeOf(serverId);
  if (probe === undefined) return [];
  const picked = new Set(nodesOf(serverId).map((node) => node.target.pid));
  return probe.processes.filter((proc) => !picked.has(proc.pid));
};

/**
 * 打开某个节点的详情
 * @param node - 要查看的节点
 */
const openDetail = (node: HotNode): void => {
  detailNode.value = node;
};

// 重新探测会换掉整份节点列表：正在看的那个节点已经不在了就把弹窗关掉，
// 免得停留在上一轮的旧信息上
watch(
  () => props.nodes,
  (nodes) => {
    if (detailNode.value === null) return;
    const target = detailNode.value.target;
    const still = nodes.some((node) => node.target.pid === target.pid && node.target.serverId === target.serverId);
    if (!still) detailNode.value = null;
  },
);

/**
 * 某台服务器下的节点
 * @param serverId - 服务器 id
 * @returns 节点列表
 */
const nodesOf = (serverId: string): HotNode[] =>
  props.nodes.filter((node) => node.target.serverId === serverId);

/**
 * 某台服务器是否已被勾选（勾上才探测它，也才纳入本次热更）
 * @param serverId - 服务器 id
 * @returns 是否勾选
 */
const isCheckedOf = (serverId: string): boolean => props.selectedServerIds.includes(serverId);

/**
 * 某台服务器的环境摘要（Arthas 与 Java 版本）
 * @param probe - 探测结果
 * @returns 摘要文字
 */
const envSummaryOf = (probe: ServerProbe | undefined): string => {
  if (probe === undefined || probe.status !== 'ok' || probe.env === null) return '';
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
  if (props.servers.length === 0) return '还没有可探测的服务器';
  return '勾选要热更的服务器，勾上就会自动探测';
});
</script>

<template>
  <div v-if="props.servers.length === 0" class="card center">
    {{ emptyText }}
  </div>

  <div v-else class="card nodes">
    <template v-for="server in props.servers" :key="server.id">
      <!-- 服务器行 -->
      <div class="srv" :data-server-id="server.id">
        <label class="check">
          <input
            type="checkbox"
            :checked="isCheckedOf(server.id)"
            :disabled="props.disabled"
            @change="emit('toggleServer', server.id)"
          />
          <span class="ellipsis">{{ server.name }}</span>
          <span v-if="server.env" class="badge">{{ server.env }}</span>
        </label>
        <span v-if="probeOf(server.id)?.status === 'error'" class="danger-text ellipsis">
          连接失败：{{ probeOf(server.id)?.error }}
        </span>
        <span v-else-if="hasResultOf(server.id)" class="badge" :class="serverStateOf(nodesOf(server.id)).tone">
          {{ serverStateOf(nodesOf(server.id)).label }}
        </span>
        <span v-else-if="probeOf(server.id) === undefined" class="muted">未探测</span>
        <span v-else class="ok-text">连接正常</span>
        <span class="muted ellipsis">{{ envSummaryOf(probeOf(server.id)) }}</span>
      </div>

      <!-- 节点行：探测出目标进程后才列出来 -->
      <div
        v-for="node in nodesOf(server.id)"
        :key="node.target.pid"
        class="node node-clickable"
        :data-pid="node.target.pid"
        :class="{ unchecked: !node.selected, running: node.status === 'running' }"
        title="点击查看这个节点的完整信息"
        @click="openDetail(node)"
      >
        <label class="check" @click.stop>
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
      <div v-if="nodesOf(server.id).length === 0 && (probeOf(server.id)?.processes.length ?? 0) > 0" class="proc-list">
        <div class="proc-list-title">该机的 java 进程（进程特征没匹配上，可据此修正）</div>
        <div v-for="proc in probeOf(server.id)?.processes ?? []" :key="proc.pid" class="proc-list-item">
          <span class="proc-list-pid">{{ proc.pid }}</span>
          <span>{{ proc.user }}</span>
          <span class="proc-list-cmd" :title="proc.command">{{ proc.command }}</span>
        </div>
      </div>
    </template>
  </div>

  <p v-if="nodeCount === 0 && props.servers.length > 0" class="faint">
    勾选上面的服务器就会自动探测，匹配到的目标进程列在这里
  </p>

  <!-- 节点详情：把命令行等原始信息完整摊开，便于判断程序找到的节点对不对 -->
  <NodeDetailDialog
    v-if="detailNode !== null"
    :node="detailNode"
    :process-pattern="props.processPattern"
    :siblings="siblingProcessesOf(detailNode.target.serverId)"
    @close="detailNode = null"
  />
</template>

<style scoped>
/* 节点行可点开详情：给出可点的暗示 */
.node-clickable {
  cursor: pointer;
}
.node-clickable:hover {
  background: var(--bg);
}
.node-clickable .node-cmd {
  text-decoration: underline dotted;
  text-underline-offset: 3px;
}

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
