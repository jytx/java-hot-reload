<script setup lang="ts">
/**
 * @file 项目新增 / 编辑表单：基本信息 + 模块绑定
 *
 * 表单是一份「编辑副本」：打开时深拷贝原配置，用户改到哪儿算哪儿，
 * 点保存才交出去；点取消直接丢弃，不影响已保存的项目。
 *
 * 「扫描模块」调 services.scanModules 列出根目录下含 src/main/java 的子目录，
 * 合并进模块绑定表（已绑定的模块不覆盖，理由见 module-rows.ts）。
 */
import { computed, ref } from 'vue';
import type { ProjectConfig } from '../../types/config';
import { createEmptyModule } from '../../types/config';
import { validateProject } from '../../core/validation';
import { pickDirectory, scanModules as scanProjectModules } from '../../services/hot-client';
import { useConfig } from '../../composables/useConfig';
import { formatMvnArgs, mergeScannedModules, parseMvnArgs } from './module-rows';
import ModuleBindingTable from './ModuleBindingTable.vue';

/** 表单的初始值（新增时是空项目，编辑时是原项目） */
const props = defineProps<{ initial: ProjectConfig }>();

/** 保存与取消由父组件（项目列表页）处理 */
const emit = defineEmits<{
  save: [project: ProjectConfig];
  cancel: [];
}>();

/** 服务器清单：模块绑定表的「部署服务器」列要列出来 */
const { servers } = useConfig();

/**
 * 深拷贝一份项目配置：数组字段逐条拷贝，表单里的编辑不会碰到原对象
 * @param project - 原配置
 * @returns 副本
 */
const cloneProject = (project: ProjectConfig): ProjectConfig => ({
  ...project,
  mvnArgs: [...project.mvnArgs],
  modules: project.modules.map((module) => ({ ...module, serverIds: [...module.serverIds] })),
});

/** 表单副本 */
const form = ref<ProjectConfig>(cloneProject(props.initial));

/** mvn 参数在输入框里是一行文本，落库时再拆成数组 */
const mvnArgsText = ref(formatMvnArgs(props.initial.mvnArgs));

/**
 * mvn 参数的解析结果（实时）：界面回显「会拆成哪几个参数」，
 * 用户一眼能看出含空格的参数有没有被拆坏
 */
const mvnArgsEcho = computed(() => parseMvnArgs(mvnArgsText.value));

/** 校验错误：空数组表示通过 */
const errors = ref<string[]>([]);

/** 「扫描模块」进行中 */
const scanning = ref(false);

/** 扫描结果或失败原因 */
const scanMessage = ref('');

/**
 * 弹出目录选择框，填入工程根目录
 */
const chooseRoot = (): void => {
  const picked = pickDirectory('选择工程根目录', form.value.rootPath);
  const first = picked[0];
  if (first === undefined || first === '') return;
  form.value.rootPath = first;
};

/**
 * 扫描工程根目录下的模块，并合并进模块绑定表
 */
const scan = async (): Promise<void> => {
  const rootPath = form.value.rootPath.trim();
  if (rootPath === '') {
    scanMessage.value = '请先填写工程根目录';
    return;
  }
  scanning.value = true;
  scanMessage.value = '';
  try {
    const result = await scanProjectModules(rootPath);
    const before = form.value.modules.length;
    form.value.modules = mergeScannedModules(form.value.modules, result.moduleDirs);
    const added = form.value.modules.length - before;
    scanMessage.value =
      added === 0 ? '没有新增模块（已绑定的模块不会被覆盖）' : `新增 ${added} 个模块，进程特征默认 java.*<模块目录>`;
  } catch (err) {
    scanMessage.value = `扫描失败：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    scanning.value = false;
  }
};

/**
 * 手工添加一行空的模块绑定
 */
const addModule = (): void => {
  form.value.modules = [...form.value.modules, createEmptyModule()];
};

/**
 * 保存：先解析 mvn 参数、再校验，通过了才交出去
 *
 * 交出去的是一份深拷贝：表单里后续的编辑不会碰到已保存的项目。
 */
const submit = (): void => {
  const parsed = parseMvnArgs(mvnArgsText.value);
  if (!parsed.ok) {
    errors.value = [parsed.error];
    return;
  }
  const candidate = cloneProject({ ...form.value, mvnArgs: [...parsed.args] });
  const found = validateProject(candidate);
  errors.value = found;
  if (found.length > 0) return;
  emit('save', candidate);
};
</script>

<template>
  <form class="card" @submit.prevent="submit">
    <div class="form-title">{{ props.initial.name === '' ? '新增项目' : `编辑：${props.initial.name}` }}</div>

    <p v-if="errors.length > 0" class="form-errors">
      <template v-for="message in errors" :key="message">· {{ message }}<br /></template>
    </p>

    <fieldset class="fsection">
      <legend>基本信息</legend>
      <div class="fgrid cols-1-2">
        <label class="field">
          <span class="field-label">名称</span>
          <input v-model.trim="form.name" class="inp" data-field="name" placeholder="如：DemoProject" />
        </label>
        <div class="field">
          <span class="field-label">工程根目录</span>
          <input v-model.trim="form.rootPath" class="inp mono" data-field="rootPath" placeholder="/Users/…/code/demo" />
          <button type="button" class="btn" data-action="choose-root" @click="chooseRoot">选择目录</button>
        </div>
      </div>
      <div class="fgrid">
        <label class="field">
          <span class="field-label">mvn 路径</span>
          <input v-model.trim="form.mvnPath" class="inp mono" data-field="mvnPath" placeholder="/opt/maven/bin/mvn" />
        </label>
        <label class="field">
          <span class="field-label">JAVA_HOME</span>
          <input v-model.trim="form.javaHome" class="inp mono" data-field="javaHome" placeholder="…/zulu-8.jdk/Contents/Home" />
        </label>
      </div>
      <label class="field mvn-args">
        <span class="field-label">mvn 参数</span>
        <input v-model="mvnArgsText" class="inp mono" data-field="mvnArgs" placeholder="-o -Dcheckstyle.skip=true -q" />
      </label>
      <p class="form-hint" data-role="mvn-args-echo">
        <template v-if="mvnArgsEcho.ok">
          将作为 {{ mvnArgsEcho.args.length }} 个参数传给 mvn：<code>{{ mvnArgsEcho.args.join('、') }}</code>
          （含空格的参数要用引号括起来，如 -Dfoo="a b"）
        </template>
        <template v-else>
          <span class="danger-text">{{ mvnArgsEcho.error }}</span>
        </template>
      </p>
      <div class="field">
        <span class="field-label">编译方式</span>
        <span class="radio-row">
          <label class="radio">
            <input type="radio" value="fast" :checked="form.compileMode === 'fast'"
              @change="form.compileMode = 'fast'" />精确编译（快）
          </label>
          <label class="radio">
            <input type="radio" value="maven" :checked="form.compileMode === 'maven'"
              @change="form.compileMode = 'maven'" />mvn 编译整个模块
          </label>
        </span>
      </div>
      <p class="form-hint" data-role="compile-mode-hint">
        <template v-if="form.compileMode === 'fast'">
          只用 javac 编译要热更新的那一个 .java（连带它的内部类），几秒就好；
          mvn compile 是模块级的，几千个源文件时即便只做增量也要 30 秒以上。
          编译不了（缺依赖、classpath 拿不到）时自动回退到 mvn 编译整个模块，不会失败。
        </template>
        <template v-else>
          每次都用 mvn 编译整个模块（以前的行为）。依赖 maven 那套编译配置
          （自定义插件、annotation processor 等）而 javac 编不了时选它。
        </template>
      </p>
    </fieldset>

    <fieldset class="fsection">
      <legend>模块绑定</legend>
      <div class="between">
        <span class="form-hint">模块目录是 src/main/java 的上一级目录；进程特征对完整命令行做正则匹配。</span>
        <button type="button" class="btn mini" data-action="scan" :disabled="scanning" @click="scan">
          {{ scanning ? '扫描中…' : '扫描模块' }}
        </button>
      </div>
      <ModuleBindingTable v-model:modules="form.modules" :servers="servers" />
      <p v-if="scanMessage !== ''" class="form-hint" data-role="scan-message">{{ scanMessage }}</p>
    </fieldset>

    <div class="form-actions">
      <button type="button" class="btn" data-action="add-module" @click="addModule">＋ 添加模块</button>
      <span class="grow"></span>
      <button type="button" class="btn" data-action="cancel" @click="emit('cancel')">取消</button>
      <button type="submit" class="btn primary" data-action="save">保存</button>
    </div>
  </form>
</template>

<style scoped>
/* mvn 参数独占一行 */
.mvn-args {
  margin-top: 8px;
}
</style>
