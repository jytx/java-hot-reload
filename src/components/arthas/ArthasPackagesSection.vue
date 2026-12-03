<script setup lang="ts">
/**
 * @file Arthas 页的「本地包库」区：列出已下载的完整包，单选一个用于推送
 *
 * 包列表来自 services.listLocalPackages（preload 侧读插件数据目录下的 arthas/）。
 * 单选选中的是「要推送到服务器的版本」，选中后推送区按这个版本推导每台服务器的动作。
 */
import { computed } from 'vue';
import type { LocalPackage } from '../../types/host';
import { formatBytes, formatDate, packageFileName, sortPackages } from './arthas-format';

/** 组件的属性 */
export interface PackagesSectionProps {
  /** 本地包库里的包 */
  packages: readonly LocalPackage[];
  /** 当前选中的包版本；空串表示没选 */
  selected: string;
  /** 读取包库失败的原因；没有则 null */
  error: string | null;
}

const props = defineProps<PackagesSectionProps>();

const emit = defineEmits<{ (event: 'select', version: string): void }>();

/** 按下载时间排序后的包列表：排序放在这里算一次，不在模板的 v-for 里反复算 */
const sortedPackages = computed<LocalPackage[]>(() => sortPackages(props.packages));
</script>

<template>
  <fieldset class="fsection">
    <legend>本地包库</legend>
    <p v-if="props.error" class="form-errors">包库：{{ props.error }}</p>
    <p v-else-if="props.packages.length === 0" class="empty">还没有下载过完整包</p>
    <div v-for="pkg in sortedPackages" :key="pkg.version" class="pkg">
      <span class="radio">
        <input
          type="radio"
          name="arthas-package"
          :value="pkg.version"
          :checked="pkg.version === props.selected"
          @change="emit('select', pkg.version)"
        />
      </span>
      <b>{{ pkg.version }}</b>
      <code :title="pkg.path">{{ packageFileName(pkg.version) }}</code>
      <span class="pkg-size">{{ formatBytes(pkg.size) }}</span>
      <span class="pkg-date">{{ formatDate(pkg.downloadedAt) }}</span>
      <span class="badge ok">完整</span>
    </div>
  </fieldset>
</template>
