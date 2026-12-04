<script setup lang="ts">
/**
 * @file 台账里记的代码差异：按类分节，节内按服务器列出变更块及其上下文
 *
 * 归属：台账页组。数据由同目录的 ledger-view.ts 备好（按类分节、服务器短名、增删行数），
 * 组件只负责画出来，不碰数据也不重算差异——差异在记台账时就算成行级存下来了。
 * 行内的样式（.diff / .diff-line / .diff-ln）是 main.css 里的全局类，与热更新页的差异视图一致。
 */
import { diffSignOf } from '../../core/diff-view';
import type { LedgerDiffClassView } from './ledger-view';

/** 组件的属性 */
export interface LedgerDiffViewProps {
  /** 按类分节的差异 */
  readonly classes: readonly LedgerDiffClassView[];
}

const props = defineProps<LedgerDiffViewProps>();
</script>

<template>
  <div class="ledger-diff">
    <section v-for="section in props.classes" :key="section.className" class="diff-class">
      <div class="diff-class-name">类 <code>{{ section.className }}</code></div>

      <div v-for="(server, index) in section.servers" :key="index" class="diff-group">
        <div class="muted diff-group-name">
          {{ server.serverLabel }} / PID {{ server.pid }}
          <span class="mono">
            <span class="ok-text">+{{ server.added }}</span>
            <span class="danger-text">−{{ server.removed }}</span>
          </span>
        </div>
        <!-- 取差异失败时写明原因：台账要如实反映这次没取到差异 -->
        <div v-if="server.error !== null" class="danger-text diff-error">取差异失败：{{ server.error }}</div>
        <div v-else-if="server.lines.length === 0" class="muted">当前运行版本与本地编译结果一致</div>
        <div v-else class="diff">
          <div
            v-for="(line, lineIndex) in server.lines"
            :key="lineIndex"
            class="diff-line"
            :class="line.change"
          >
            <span class="diff-ln" :title="line.change === 'del' ? '旧版本行号' : '新版本行号'">
              {{ line.change === 'del' ? '旧' : '新' }}{{ line.lineNumber }}
            </span>
            <span>{{ diffSignOf(line.change) }} {{ line.text }}</span>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* 差异区整体比正文小一号：它是记录下面挂着的细节，不是主内容 */
.ledger-diff {
  margin-top: 4px;
  font-size: 12px;
}
/* 类与类之间分开：一次热更多个文件时台账里会有好几节 */
.diff-class + .diff-class {
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.diff-class-name {
  margin-bottom: 4px;
}
.diff-group + .diff-group {
  margin-top: 6px;
}
.diff-group-name {
  margin-bottom: 2px;
}
.diff-error {
  font-size: 12px;
}
/* 差异正文限高并自己滚动：一条记录展开后不能把整个列表顶没 */
.diff {
  max-height: 220px;
}
</style>
