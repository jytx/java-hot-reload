<script setup lang="ts">
/**
 * @file 热更新页步骤 ①：选择 Java 文件（拖拽 / 点击选择 / 粘贴路径后回车）
 *
 * 组件只负责展示与派发：拖拽、点按钮、回车这三种交互各自抛一个事件，
 * 由 useHotRun 去调宿主能力（取路径、弹文件框）并做校验，组件不碰 window.services。
 *
 * 未选文件时显示拖放区，选好后换成文件卡片（文件名 + 路径 + 项目/模块/类/产物）。
 * 「产物」这一行只有 prepare 编译完之后才有值（class 是那一刻才生成的），之前不显示。
 */
import { computed, ref, watch } from 'vue';

/** 组件的属性 */
export interface FilePickerProps {
  /** 输入框里的路径 */
  readonly filePath: string;
  /** 文件不合法时的红字提示 */
  readonly fileError: string;
  /** 文件是否已被接受（已选中并解析通过） */
  readonly hasFile: boolean;
  /** 识别出的项目名 */
  readonly projectName: string;
  /** 识别出的模块目录 */
  readonly moduleName: string;
  /** 识别出的类全名 */
  readonly className: string;
  /** 编译产物文件名（prepare 之后才有） */
  readonly classFiles: readonly string[];
  /** 产物主版本号（prepare 之后才有） */
  readonly majorVersion: number | null;
  /** 产物主版本号对应的 Java 版本（prepare 之后才有） */
  readonly majorJavaVersion: number | null;
  /** 是否锁定文件选择（探测或执行期间） */
  readonly disabled: boolean;
}

const props = defineProps<FilePickerProps>();

/** 用户点按钮、拖文件、回车这三种意图，交给 useHotRun 处理 */
const emit = defineEmits<{
  pick: [];
  drop: [file: File];
  submit: [path: string];
}>();

/** 是否正悬停在拖放区上（只用于高亮） */
const dragover = ref(false);

/** 输入框里的临时文本 */
const draft = ref(props.filePath);

// 上层改了路径（自动填入剪贴板、上次选择的文件）时，输入框跟着变
watch(
  () => props.filePath,
  (value) => {
    draft.value = value;
  },
);

/** 文件名（路径的最后一段） */
const fileName = computed(() => props.filePath.split('/').pop() ?? props.filePath);

/** 所在目录（路径去掉最后一段），用来显示「文件在哪」 */
const fileDir = computed(() => {
  const index = props.filePath.lastIndexOf('/');
  return index <= 0 ? props.filePath : props.filePath.slice(0, index);
});

/**
 * 拖放：取第一个文件交给上层
 * @param event - 拖放事件
 */
const onDrop = (event: DragEvent): void => {
  dragover.value = false;
  if (props.disabled) return;
  const file = event.dataTransfer?.files[0];
  if (file === undefined) return;
  emit('drop', file);
};

/**
 * 回车提交路径
 */
const onSubmit = (): void => {
  emit('submit', draft.value);
};
</script>

<template>
  <!-- 未选文件：拖放区 + 粘贴路径 -->
  <div
    v-if="!props.hasFile"
    class="dropzone"
    :class="{ dragover }"
    @dragover.prevent="dragover = true"
    @dragenter.prevent="dragover = true"
    @dragleave.prevent="dragover = false"
    @drop.prevent="onDrop"
  >
    <div class="drop-main">
      把 .java 文件拖到这里，或
      <button type="button" class="btn" :disabled="props.disabled" @click="emit('pick')">点击选择文件</button>
    </div>
    <div class="drop-sub">
      <span class="nowrap">也可以粘贴路径后回车：</span>
      <input
        v-model="draft"
        class="inp mono"
        :disabled="props.disabled"
        placeholder="/Users/dev/…/demo-order/src/main/java/…/SaleOrderService.java"
        @keydown.enter.prevent="onSubmit"
      />
    </div>
    <p v-if="props.fileError !== ''" class="file-error">{{ props.fileError }}</p>
  </div>

  <!-- 已选文件：文件卡片 -->
  <div v-else class="card">
    <div class="between">
      <div class="stack">
        <div class="filename">{{ fileName }}</div>
        <div class="path ellipsis" :title="props.filePath">{{ fileDir }}</div>
      </div>
      <button type="button" class="btn" :disabled="props.disabled" @click="emit('pick')">更换</button>
    </div>
    <dl class="kv">
      <div>
        <dt>项目</dt>
        <dd><span class="select">{{ props.projectName }}</span></dd>
        <dt>模块</dt>
        <dd><code>{{ props.moduleName }}</code></dd>
      </div>
      <div>
        <dt>类</dt>
        <dd><code>{{ props.className }}</code></dd>
      </div>
      <div v-if="props.classFiles.length > 0">
        <dt>产物</dt>
        <dd>
          <code v-for="name in props.classFiles" :key="name">{{ name }}</code>
          <span v-if="props.majorVersion !== null" class="faint">
            主版本号 {{ props.majorVersion }}<template v-if="props.majorJavaVersion !== null">（Java {{ props.majorJavaVersion }}）</template>
          </span>
        </dd>
      </div>
    </dl>
  </div>
</template>

<style scoped>
/* 红字提示：输入框下方，路径不合法时出现 */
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
</style>
