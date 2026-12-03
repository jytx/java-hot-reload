<script setup lang="ts">
/**
 * @file 项目页（页签 projects）的根组件：项目卡片列表 + 新增 / 编辑 / 删除
 *
 * 一张卡片 = 一个项目：名称、工程根目录、mvn 路径、JDK、mvn 参数，
 * 下面这张卡片内嵌一张「模块绑定」表（模块目录 / 进程特征 / 部署到）。
 *
 * 根元素用 .panel（样式见 src/styles/main.css 顶部索引）；
 * 「＋ 新增项目」放 <Teleport defer to=".toolbar-right">（defer 不能省，理由见 src/App.vue 的文件头）。
 * 删除走骨架提供的 ConfirmDialog 做二次确认；轻提示用骨架的 Toast。
 */
import { ref } from 'vue';
import type { ProjectConfig } from '../../types/config';
import { createEmptyProject } from '../../types/config';
import { useConfig } from '../../composables/useConfig';
import { useToast } from '../../composables/useToast';
import ConfirmDialog from '../common/ConfirmDialog.vue';
import Toast from '../common/Toast.vue';
import ProjectForm from './ProjectForm.vue';
import { formatMvnArgs } from './module-rows';
import { javaHomeLabel, shortenPath } from './project-summary';

const { projects, servers, saveProjects } = useConfig();
const toast = useToast();
// 提示状态解构成顶层 ref：模板里会自动解包，直接用 toast.message 会拿到 Ref 对象本身
const { message: toastMessage, visible: toastVisible } = toast;

/** 正在编辑的项目：null 表示显示列表 */
const editing = ref<ProjectConfig | null>(null);

/** 待删除的项目：非 null 时弹二次确认 */
const deleting = ref<ProjectConfig | null>(null);

/**
 * 服务器 id → 服务器名称：模块绑定表要显示部署到哪几台
 * @param serverId - 服务器 id
 * @returns 服务器名称；服务器已被删除时退回 id
 */
const serverNameOf = (serverId: string): string =>
  servers.value.find((server) => server.id === serverId)?.name ?? serverId;

/**
 * 开始新增项目
 */
const startCreate = (): void => {
  editing.value = createEmptyProject();
};

/**
 * 开始编辑项目
 * @param project - 要编辑的项目
 */
const startEdit = (project: ProjectConfig): void => {
  editing.value = project;
};

/**
 * 保存项目：已存在的按 id 替换，没有的追加到末尾
 * @param project - 表单交出来的项目
 */
const handleSave = (project: ProjectConfig): void => {
  const exists = projects.value.some((item) => item.id === project.id);
  const next = exists
    ? projects.value.map((item) => (item.id === project.id ? project : item))
    : [...projects.value, project];
  try {
    saveProjects(next);
  } catch (err) {
    toast.show(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  editing.value = null;
  toast.show(exists ? '项目已更新' : '项目已添加');
};

/**
 * 确认删除：把项目从列表里去掉并落库
 */
const confirmDelete = (): void => {
  const target = deleting.value;
  if (target === null) return;
  try {
    saveProjects(projects.value.filter((item) => item.id !== target.id));
  } catch (err) {
    toast.show(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  deleting.value = null;
  toast.show(`已删除项目「${target.name}」`);
};
</script>

<template>
  <div class="panel">
    <!-- 页面级主按钮：放在顶栏右侧（defer 不能省，理由见 src/App.vue 的文件头） -->
    <Teleport defer to=".toolbar-right">
      <button v-if="editing === null" type="button" class="btn primary" data-action="add-project" @click="startCreate">
        ＋ 新增项目
      </button>
    </Teleport>

    <ProjectForm
      v-if="editing !== null"
      :initial="editing"
      @save="handleSave"
      @cancel="editing = null"
    />

    <template v-else>
      <div v-if="projects.length === 0" class="card center">
        还没有项目。点右上角「＋ 新增项目」填一个：工程根目录、mvn 路径、JAVA_HOME，
        再用「扫描模块」把模块列出来。
      </div>

      <div class="cards">
        <section v-for="project in projects" :key="project.id" class="card project-card">
          <div class="card-head">
            <span class="card-name">{{ project.name }}</span>
            <code class="muted ellipsis project-root" :title="project.rootPath">{{ project.rootPath }}</code>
            <span class="grow"></span>
            <button type="button" class="btn" data-action="edit-project" @click="startEdit(project)">编辑</button>
            <button type="button" class="btn danger" data-action="delete-project" @click="deleting = project">
              删除
            </button>
          </div>

          <div class="card-body">
            <span>mvn <code :title="project.mvnPath">{{ shortenPath(project.mvnPath, 4) }}</code></span>
            <span>JDK <code :title="project.javaHome">{{ javaHomeLabel(project.javaHome) }}</code></span>
            <span>参数 <code>{{ formatMvnArgs(project.mvnArgs) }}</code></span>
          </div>

          <div class="card-foot">模块绑定</div>

          <table class="bind-table">
            <thead>
              <tr>
                <th>模块目录</th>
                <th>进程特征</th>
                <th>部署到</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="module in project.modules" :key="module.id">
                <td><code>{{ module.moduleDir }}</code></td>
                <td><code>{{ module.processPattern }}</code></td>
                <td class="muted">{{ module.serverIds.map(serverNameOf).join('，') }}</td>
              </tr>
              <tr v-if="project.modules.length === 0">
                <td colspan="3" class="muted">还没有模块绑定</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>
    </template>

    <ConfirmDialog
      v-if="deleting !== null"
      title="删除项目"
      :message="`确定删除项目「${deleting.name}」吗？该项目的模块绑定会一并删除；历史台账仍会保留。`"
      confirm-text="删除"
      cancel-text="取消"
      danger
      @confirm="confirmDelete"
      @cancel="deleting = null"
    />

    <Toast :message="toastMessage" :visible="toastVisible" />
  </div>
</template>

<style scoped>
/* 卡片里的工程根目录：占满剩余宽度并截断，完整路径放在 title 里 */
.project-root {
  min-width: 0;
  flex: 1 1 auto;
}

/* 模块绑定表与卡片脚注之间不要留太多空隙 */
.project-card .bind-table {
  margin-top: 4px;
}
</style>
