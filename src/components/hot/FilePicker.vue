<script setup lang="ts">
/**
 * @file 热更新页步骤 ①：选择 Java 文件（拖拽 / 点击选择 / 粘贴路径后回车，三种方式都可以一次给多个）
 *
 * 组件只负责展示与派发：拖拽、点按钮、回车、移除这四种交互各自抛一个事件，
 * 由 useHotRun 去调宿主能力（取路径、弹文件框）并做校验，组件不碰 window.services。
 * 文件列表是追加式的：还没选文件时显示拖放区，选了之后换成文件列表（每行：文件名、类全名、移除），
 * 下面是项目 / 模块 / 产物；两者是同一个元素，选了文件之后仍然可以继续往里拖、往粘贴框里追加。
 * 「产物」只有 prepare 编译完之后才有值（class 是那一刻才生成的），之前不显示。
 */
import { computed, ref, watch } from 'vue';
import type { ClassFileInfo } from '../../types/run';
import type { HotFile } from './hot-rules';

/** 组件的属性 */
export interface FilePickerProps {
  /** 已选的文件 */
  readonly files: readonly HotFile[];
  /** 文件不合法时的红字提示 */
  readonly fileError: string;
  /** 识别出的项目名 */
  readonly projectName: string;
  /** 识别出的模块目录 */
  readonly moduleName: string;
  /** 编译产物（prepare 之后才有） */
  readonly classFiles: readonly ClassFileInfo[];
  /** 产物主版本号（prepare 之后才有） */
  readonly majorVersion: number | null;
  /** 产物主版本号对应的 Java 版本（prepare 之后才有） */
  readonly majorJavaVersion: number | null;
  /** 是否锁定文件选择（探测或执行期间） */
  readonly disabled: boolean;
}

/** 归拢后的一个类的产物 */
interface ArtifactGroup {
  readonly className: string;
  /** 这个类产出的 class 文件名（内部类也在） */
  readonly names: readonly string[];
}

const props = defineProps<FilePickerProps>();

/** 用户点按钮、拖文件、回车、移除这四种意图，交给 useHotRun 处理 */
const emit = defineEmits<{
  pick: [];
  drop: [files: File[]];
  submit: [text: string];
  remove: [path: string];
}>();

/** 是否正悬停在拖放区上（只用于高亮） */
const dragover = ref(false);

/** 输入框里的临时文本 */
const draft = ref('');

/** 一个文件都没有：显示拖放区；有文件则显示文件列表 */
const empty = computed(() => props.files.length === 0);

/** 按类归拢的产物：类按首次出现的顺序 */
const artifactsByClass = computed<ArtifactGroup[]>(() => {
  const classNames = [...new Set(props.classFiles.map((file) => file.className))];
  return classNames.map((className) => ({
    className,
    names: props.classFiles.filter((file) => file.className === className).map((file) => file.name),
  }));
});

// 上层清空了列表（移除最后一个文件）时，输入框里的草稿不留着，免得看起来像还没提交的路径
watch(empty, (isEmpty) => {
  if (isEmpty) draft.value = '';
});

/**
 * 拖放：把全部文件交给上层（追加进列表）
 * @param event - 拖放事件
 */
const onDrop = (event: DragEvent): void => {
  dragover.value = false;
  if (props.disabled) return;
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length === 0) return;
  emit('drop', files);
};

/**
 * 拖着东西离开拖放区时取消高亮。
 * 在区内子元素之间移动也会触发 dragleave，只有真的离开整个区域时才取消，否则高亮会闪。
 * @param event - 拖动离开事件
 */
const onDragleave = (event: DragEvent): void => {
  const zone = event.currentTarget;
  if (zone instanceof HTMLElement && zone.contains(event.relatedTarget as Node | null)) return;
  dragover.value = false;
};

/**
 * 回车提交路径。提交后清空输入框：进没进列表看文件列表和提示就行，输入框里不用再留着这一批
 */
const onSubmit = (): void => {
  if (draft.value.trim() === '') return;
  emit('submit', draft.value);
  draft.value = '';
};

/**
 * 文件名（路径的最后一段）
 * @param path - 文件路径
 * @returns 文件名
 */
const fileNameOf = (path: string): string => path.split('/').pop() ?? path;

/** 粘贴框的行数：跟着内容里的行数走（粘贴进来多个路径时能看到全部），最多 3 行，再多在框内滚动 */
const pasteRows = computed<number>(() => Math.min(3, Math.max(1, draft.value.split('\n').length)));

/** 粘贴框的占位提示：还没选文件时是填入，已有文件时是追加 */
const pasteHint = computed<string>(() =>
  empty.value ? '/Users/dev/…/demo-order/src/main/java/…/SaleOrderService.java' : '粘贴路径后回车追加（多个路径每行一个）',
);
</script>

<template>
  <!-- 拖放区与文件列表是同一个元素：选了文件之后还能继续往里拖 -->
  <div
    class="filecard"
    :class="{ dropzone: empty, card: !empty, dragover }"
    @dragenter.prevent="dragover = true"
    @dragover.prevent="dragover = true"
    @dragleave.prevent="onDragleave"
    @drop.prevent="onDrop"
  >
    <!-- 还没选文件：拖放区 -->
    <div v-if="empty" class="drop-main">
      把 .java 文件拖到这里（可一次拖多个），或
      <button type="button" class="btn" :disabled="props.disabled" @click="emit('pick')">点击选择文件</button>
    </div>

    <!-- 已选文件：文件列表 + 项目 / 模块 / 产物 -->
    <template v-else>
      <div class="between">
        <span class="muted">已选 {{ props.files.length }} 个文件（须属于同一个模块），可以继续拖入或粘贴追加</span>
        <button type="button" class="btn" data-action="add-files" :disabled="props.disabled" @click="emit('pick')">添加文件</button>
      </div>
      <ul class="file-list">
        <li v-for="file in props.files" :key="file.path" class="file-row" :data-path="file.path">
          <span class="filename" :title="file.path">{{ fileNameOf(file.path) }}</span>
          <code class="file-class ellipsis" :title="file.path">{{ file.className }}</code>
          <button
            type="button"
            class="btn mini"
            data-action="remove-file"
            :disabled="props.disabled"
            title="从列表里移除这个文件"
            @click="emit('remove', file.path)"
          >
            移除
          </button>
        </li>
      </ul>
      <dl class="kv">
        <div>
          <dt>项目</dt>
          <dd><span class="select">{{ props.projectName }}</span></dd>
          <dt>模块</dt>
          <dd><code>{{ props.moduleName }}</code></dd>
        </div>
      </dl>
      <!-- 产物按类一行：类全名 → 它的 class 文件 -->
      <ul v-if="artifactsByClass.length > 0" class="artifacts">
        <li
          v-for="artifact in artifactsByClass"
          :key="artifact.className"
          class="artifact-row"
          :data-class-name="artifact.className"
        >
          <span class="artifact-label">产物</span>
          <code class="artifact-class">{{ artifact.className }}</code>
          <span class="faint">→</span>
          <span class="artifact-names">
            <code v-for="name in artifact.names" :key="name">{{ name }}</code>
          </span>
        </li>
      </ul>
      <div v-if="props.majorVersion !== null" class="artifact-version faint">
        产物主版本号 {{ props.majorVersion
        }}<template v-if="props.majorJavaVersion !== null">（Java {{ props.majorJavaVersion }}）</template>
      </div>
    </template>

    <!-- 两种形态都有：粘贴路径后回车。用 textarea 而不是 input：input 粘贴多行文本时浏览器会把换行直接去掉，
         几个路径粘成一串；textarea 才能保留「每行一个」 -->
    <div class="drop-sub">
      <span v-if="empty" class="nowrap">也可以粘贴路径后回车（多个路径每行一个）：</span>
      <textarea
        v-model="draft"
        class="inp mono paste"
        :rows="pasteRows"
        :disabled="props.disabled"
        :placeholder="pasteHint"
        @keydown.enter.prevent="onSubmit"
      ></textarea>
    </div>

    <p v-if="props.fileError !== ''" class="file-error">{{ props.fileError }}</p>
  </div>
</template>

<style scoped>
/* 两种形态共用：拖进来时高亮，暗示可以继续追加 */
.filecard.dragover {
  border-color: var(--info);
  background: #f0f6fc;
}
/* 已选文件的卡片：虚线边框提示还能往里拖 */
.card {
  border-style: dashed;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
/* 已选文件时粘贴框靠左，与上面的文件列表对齐 */
.card .drop-sub {
  justify-content: flex-start;
}
/* 粘贴框：高度跟着行数走（rows），不许手动拖拽改大小；多出来的内容在框内滚动 */
.paste {
  height: auto;
  resize: none;
  overflow-x: auto;
  overflow-y: hidden;
}
/* 红字提示：路径不合法时出现 */
.file-error {
  color: var(--danger);
  font-size: 12px;
  text-align: left;
  max-width: 100%;
  word-break: break-all;
}
/* 提示语与输入框排在一行，不换行 */
.nowrap {
  white-space: nowrap;
}
/* 文件列表：文件多时限高滚动（约三行），把窗口高度留给下方的节点与日志 */
.file-list,
.artifacts {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.file-list {
  max-height: 76px;
}
/* 产物：类全名长时一类会占到两行，限高三行，更多的类在块内滚动 */
.artifacts {
  max-height: 62px;
  font-size: 12px;
}
.file-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
}
.file-class { font-size: 11px; color: var(--muted); }
.artifact-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}
/* 标签宽度与上面「项目」「模块」的标签一致，内容起点对齐 */
.artifact-label { color: var(--muted); width: 30px; flex-shrink: 0; }
/* 类全名按内容宽度排，实在放不下才从中间断开 */
.artifact-class { overflow-wrap: anywhere; }
/* class 文件名占满剩余宽度：多到放不下时在文件名之间换行，不把文件名从中间断开 */
.artifact-names {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.artifact-names code { white-space: nowrap; }
.artifact-version { font-size: 12px; }
</style>
