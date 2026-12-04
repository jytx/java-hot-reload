<script setup lang="ts">
/**
 * @file 节点详情弹窗：把一个目标节点的原始信息完整摊开
 *
 * 节点行里的命令行是截断的（启动参数动辄上千字，界面上一行放不下），
 * 用户要判断「程序找到的这个节点对不对」，就得看到完整信息：属主、启动时间、
 * telnet 端口、匹配用的进程特征、完整命令行原文。
 *
 * 这里只展示，不做任何动作：节点是探测出来的原始结果，改与不改都该由用户
 * 回到「项目」页调整进程特征，而不是在这里选。
 */
import { onMounted, onUnmounted } from 'vue';
import type { HotNode } from '../hot-rules';
import type { ProbeProcess } from '../../../types/probe';
import { formatNodeState } from '../hot-format';

/** 弹窗属性 */
export interface NodeDetailProps {
  /** 要查看的节点 */
  node: HotNode;
  /** 模块绑定里的进程特征：程序就是按它把这个节点挑出来的 */
  processPattern: string;
  /** 同一台机器上其它没被选中的 java 进程：进程特征写窄了时靠它看出漏了谁 */
  siblings: readonly ProbeProcess[];
}

const props = defineProps<NodeDetailProps>();

const emit = defineEmits<{
  close: [];
}>();

/** 按 Esc 关闭：弹窗是模态的，键盘操作要跟得上 */
const onKeydown = (event: KeyboardEvent): void => {
  if (event.key === 'Escape') emit('close');
};

onMounted(() => {
  document.addEventListener('keydown', onKeydown);
});

onUnmounted(() => {
  document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div class="mask" @click.self="emit('close')">
    <div class="dialog node-detail" role="dialog" aria-modal="true" aria-label="节点详情">
      <h3 class="dlg-title">节点详情</h3>

      <dl class="node-detail-grid">
        <dt>服务器</dt>
        <dd>{{ props.node.target.serverName }}</dd>
        <dt>PID</dt>
        <dd class="mono">{{ props.node.target.pid }}</dd>
        <dt>属主</dt>
        <dd>{{ props.node.target.user }}</dd>
        <dt>启动时间</dt>
        <dd class="mono">{{ props.node.target.startedAt }}</dd>
        <dt>telnet 端口</dt>
        <dd class="mono">{{ props.node.target.telnetPort }}</dd>
        <dt>匹配特征</dt>
        <dd class="mono">{{ props.processPattern === '' ? '（没有填进程特征）' : props.processPattern }}</dd>
        <dt>当前状态</dt>
        <dd>{{ formatNodeState(props.node) }}</dd>
        <template v-if="props.node.classLoaderHash !== null">
          <dt>ClassLoader Hash</dt>
          <dd class="mono">{{ props.node.classLoaderHash }}</dd>
        </template>
      </dl>

      <p v-if="props.node.message !== ''" class="node-detail-msg">{{ props.node.message }}</p>

      <p class="dlg-sub node-detail-cmd-title">完整命令行</p>
      <pre class="node-detail-cmd mono">{{ props.node.target.command }}</pre>

      <!-- 同一台机器上其它没被选中的 java 进程：进程特征写窄了时靠它看出漏了谁 -->
      <template v-if="props.siblings.length > 0">
        <p class="dlg-sub node-detail-cmd-title">该机其它 java 进程（没被当前特征选中）</p>
        <ul class="node-detail-siblings">
          <li v-for="proc in props.siblings" :key="proc.pid">
            <span class="mono">{{ proc.pid }}</span>
            <span class="muted">{{ proc.user }}</span>
            <code class="node-detail-sibling-cmd">{{ proc.command }}</code>
          </li>
        </ul>
      </template>

      <div class="btn-group" style="margin-top: 14px; justify-content: flex-end">
        <button type="button" class="btn" data-action="close-detail" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 字段名与字段值两列：字段名按内容宽度，字段值占满剩余宽度 */
.node-detail-grid {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 4px 14px;
  margin: 10px 0 0;
  font-size: 12px;
}
.node-detail-grid dt {
  color: var(--muted);
}
.node-detail-grid dd {
  margin: 0;
  word-break: break-all;
}

/* 执行后的消息：失败原因之类，一并摊开 */
.node-detail-msg {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--fg);
  word-break: break-all;
}

/* 「完整命令行」「该机其它 java 进程」两个小标题：与上面的字段网格拉开距离 */
.node-detail-cmd-title {
  margin: 14px 0 0;
}

/* 完整命令行：原样显示、自动换行、超出可滚动 */
.node-detail-cmd {
  margin: 6px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  font-size: 11px;
  line-height: 17px;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 260px;
  overflow: auto;
}

/* 该机其它 java 进程：一行一个，命令行同样截断（完整内容在 title 里） */
.node-detail-siblings {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  font-size: 11px;
}
.node-detail-siblings li {
  display: flex;
  gap: 10px;
  padding: 3px 0;
  border-bottom: 1px solid var(--divider);
}
.node-detail-sibling-cmd {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
