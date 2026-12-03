<script setup lang="ts">
/**
 * @file 服务器页（页签 servers）的根组件：卡片列表 + 新增/编辑表单 + 删除二次确认
 *
 * 归属：服务器页组。子组件放同目录：ServerCard（卡片）、ServerForm（表单）。
 * 「安装」入口用 useNav().goTo('arthas', { preselectServerIds: [server.id] }) 跳转。
 * 根元素用 .panel（样式见 src/styles/main.css 顶部索引）；
 * 「＋ 新增服务器」放 <Teleport defer to=".toolbar-right">（defer 不能省，理由见 src/App.vue 的文件头）。
 *
 * 数据的读写分工：服务器列表走 useConfig（共享状态 + dbStorage 持久化），
 * 探测走 useServerActions（内部用 useServerProbe 的共享缓存，60 秒内不重复探测）。
 */
import { computed, onMounted, ref } from 'vue';
import type { ServerConfig } from '../../types/config';
import { createEmptyServer } from '../../types/config';
import { useConfig } from '../../composables/useConfig';
import { useNav } from '../../composables/useNav';
import { useToast } from '../../composables/useToast';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import Toast from '../common/Toast.vue';
import ServerCard from './ServerCard.vue';
import ServerForm from './ServerForm.vue';
import { bindingsOfServer, deployedModuleLabelsOf } from './server-view';
import { useServerActions } from './useServerActions';

const { servers, projects } = useConfig();
const { goTo } = useNav();
// 轻提示的状态在模板里要用：解构成顶层绑定后模板会自动解包 ref
const { message: toastMessage, visible: toastVisible, show: showToast } = useToast();
const { mirrors, probing, errors, probeServer, syncFromCache, saveServer, removeServer } = useServerActions();

/** 正在编辑的服务器；为 null 表示当前是列表态 */
const editing = ref<ServerConfig | null>(null);
/** 表单标题 */
const formTitle = ref('');
/** 待删除的服务器；非 null 时弹二次确认 */
const pendingDelete = ref<ServerConfig | null>(null);

/** 每台服务器上部署了哪些模块 */
const moduleLabels = computed<Record<string, string[]>>(() => {
  const next: Record<string, string[]> = {};
  for (const server of servers.value) {
    next[server.id] = deployedModuleLabelsOf(projects.value, server.id);
  }
  return next;
});

/** 删除确认框的说明文字：顺带说清楚会连带清掉哪些模块绑定 */
const deleteMessage = computed(() => {
  const target = pendingDelete.value;
  if (target === null) return '';
  const bindings = bindingsOfServer(projects.value, target.id);
  const bindingText =
    bindings.length === 0
      ? ''
      : `它被 ${bindings.length} 个模块绑定（${bindings.map((item) => `${item.projectName} / ${item.moduleDir}`).join('、')}），这些绑定会一并移除。`;
  return `确定删除「${target.name}」（${target.host}）吗？该服务器的连接信息会一并清除，且无法恢复。${bindingText}`;
});

onMounted(() => {
  // 别的页面探过的服务器，这里直接显示已有结果，不必再连一次服务器
  syncFromCache();
});

const openCreate = (): void => {
  formTitle.value = '新增服务器';
  editing.value = createEmptyServer();
};

const openEdit = (server: ServerConfig): void => {
  formTitle.value = `编辑：${server.name}`;
  editing.value = { ...server };
};

const closeForm = (): void => {
  editing.value = null;
};

/** 保存成功：落库后回到列表，并提示一句 */
const onSave = (config: ServerConfig): void => {
  try {
    saveServer(config);
    closeForm();
    showToast('已保存服务器配置');
  } catch (err) {
    showToast(`保存失败：${err instanceof Error ? err.message : String(err)}`);
  }
};

/** 点删除：先记下待删除的服务器，等确认框确认 */
const requestRemove = (server: ServerConfig): void => {
  pendingDelete.value = server;
};

/** 确认删除 */
const confirmRemove = (): void => {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (target === null) return;
  try {
    removeServer(target.id);
    showToast(`已删除「${target.name}」`);
  } catch (err) {
    showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
  }
};

/** 未装 Arthas：跳到 Arthas 页并预选这台服务器 */
const installArthas = (server: ServerConfig): void => {
  goTo('arthas', { preselectServerIds: [server.id] });
};
</script>

<template>
  <div class="panel">
    <Teleport defer to=".toolbar-right">
      <button
        v-if="editing === null"
        type="button"
        class="btn primary"
        data-action="create"
        @click="openCreate"
      >
        ＋ 新增服务器
      </button>
    </Teleport>

    <ServerForm
      v-if="editing !== null"
      :initial="editing"
      :title="formTitle"
      @save="onSave"
      @cancel="closeForm"
    />

    <div v-else class="cards">
      <ServerCard
        v-for="server in servers"
        :key="server.id"
        :server="server"
        :snapshot="mirrors[server.id]?.snapshot ?? null"
        :probing="probing[server.id] === true"
        :error="errors[server.id] ?? ''"
        :module-labels="moduleLabels[server.id] ?? []"
        @probe="probeServer($event, 'cached')"
        @reprobe="probeServer($event, 'force')"
        @edit="openEdit"
        @remove="requestRemove"
        @install="installArthas"
      />
      <p v-if="servers.length === 0" class="empty" data-role="empty">
        还没有服务器。点右上角「＋ 新增服务器」添加一台。
      </p>
    </div>

    <ConfirmDialog
      v-if="pendingDelete !== null"
      title="删除服务器"
      :message="deleteMessage"
      confirm-text="删除"
      cancel-text="取消"
      :danger="true"
      @confirm="confirmRemove"
      @cancel="pendingDelete = null"
    />

    <Toast :message="toastMessage" :visible="toastVisible" />
  </div>
</template>
