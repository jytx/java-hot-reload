<script setup lang="ts">
/**
 * @file 服务器表单的第二节：热更新（环境标记、提交前对比、远端路径与版本）
 *
 * 从 ServerForm 拆出来：这一节自成一段，拆开后表单本体只剩连接那一节与动作条。
 *
 * 表单值通过 form 这个对象传进来：它是父组件里的本地副本（不是 props 的原始值），
 * 改它的字段等于改表单，改完由父组件统一抛给上层。
 */
import type { ServerConfig } from '../../types/config';

/** 组件的属性 */
export interface ServerHotSectionProps {
  /** 表单里的服务器配置（本地副本，直接改它的字段） */
  readonly form: ServerConfig;
  /** 这台服务器已装的 Arthas 版本（探测过才有），用于「使用版本」的候选项 */
  readonly installedVersions: readonly string[];
}

const props = defineProps<ServerHotSectionProps>();
</script>

<template>
  <fieldset class="fsection">
    <legend>热更新</legend>
    <div class="fgrid">
      <label class="field">
        <span class="field-label">环境</span>
        <input
          v-model.trim="props.form.env"
          class="inp"
          data-field="env"
          placeholder="生产 / 测试 / 预发…（自由填写，只作标记）"
        />
      </label>
      <div class="field">
        <span class="field-label">提交前对比</span>
        <span class="radio-row">
          <label class="radio">
            <input type="checkbox" v-model="props.form.compareBeforeApply" data-field="compareBeforeApply" />
            替换前先对比代码，确认后才替换
          </label>
        </span>
      </div>
      <label class="field">
        <span class="field-label">启动 boot 的 java</span>
        <input v-model.trim="props.form.javaPath" class="inp" data-field="javaPath" placeholder="java" />
      </label>
      <label class="field">
        <span class="field-label">arthas-boot.jar</span>
        <input
          v-model.trim="props.form.bootJarPath"
          class="inp mono"
          data-field="bootJarPath"
          placeholder="/app/arthas/arthas-boot.jar"
        />
      </label>
      <div class="field">
        <span class="field-label">一并更新 boot jar</span>
        <span class="radio-row">
          <label class="radio">
            <input type="checkbox" v-model="props.form.updateBootJar" data-field="updateBootJar" />
            推送时用新包里的 arthas-boot.jar 覆盖上面的路径
          </label>
        </span>
      </div>
      <label class="field">
        <span class="field-label">使用版本</span>
        <input
          v-model.trim="props.form.arthasVersion"
          class="inp"
          data-field="arthasVersion"
          list="arthas-version-candidates"
          placeholder="留空＝自动取 ~/.arthas/lib 下最高版本"
        />
      </label>
      <label class="field">
        <span class="field-label">class 上传目录</span>
        <input
          v-model.trim="props.form.remoteWorkDir"
          class="inp mono"
          data-field="remoteWorkDir"
          placeholder="/tmp/hotdeploy"
        />
      </label>
    </div>
    <!-- 使用版本的候选项：这台机器已装的版本（探测过才有）；没装过的版本仍可手填 -->
    <datalist id="arthas-version-candidates">
      <option v-for="version in props.installedVersions" :key="version" :value="version" />
    </datalist>
    <p class="form-hint" data-role="version-hint">
      {{
        props.installedVersions.length > 0
          ? `这台服务器已装：${props.installedVersions.join('、')}；留空＝自动取已装的最高版本`
          : '留空＝自动取 ~/.arthas/lib 下最高版本；指定版本必须形如 3.7.3'
      }}
    </p>
    <!-- 「一并更新 boot jar」的影响：它是共用文件，且必须与库同大版本 -->
    <p class="form-hint" data-role="update-boot-jar-hint">
      默认不更新：boot jar 常被同一台机器上的多个节点共用，覆盖会影响所有节点；
      而且库与 boot jar 必须同一个大版本（3.x 的 boot 只认 3.x 的库）。
      开启后推送会用新包里的 arthas-boot.jar 覆盖它，覆盖前自动备份成「.bak-时间戳」，
      两个文件内容完全相同时不覆盖。
    </p>
  </fieldset>
</template>
