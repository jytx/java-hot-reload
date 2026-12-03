<script setup lang="ts">
/**
 * @file 服务器表单：分「连接」「热更新」两节，保存前校验与查重、就地显示测试连接结果
 *
 * 校验用骨架提供的 src/core/validation.ts 的 validateServer（同一份规则，各页一致）；
 * 测试连接经 src/services/hot-client.ts 调宿主的 testConnection，组件不直接碰 window.services。
 * 表单数据是编辑副本：ServerConfig 全是基元字段，浅拷贝即深拷贝，与列表里的原数据互不影响。
 */
import { computed, ref, watch } from 'vue';
import type { AuthType, ServerConfig } from '../../types/config';
import { validateServer } from '../../core/validation';
import { switchUserOf } from '../../core/server-identity';
import { testConnection } from '../../services/hot-client';
import { useConfig } from '../../composables/useConfig';
import { duplicateEndpointOf, fingerprintOf } from './server-view';
import { testConnectionTextOf } from './probe-view';
import { useServerActions } from './useServerActions';

const props = defineProps<{
  /** 表单初始值：新增时是空表单，编辑时是被编辑服务器的一份副本 */
  initial: ServerConfig;
  /** 表单标题（「新增服务器」「编辑：xxx」） */
  title: string;
}>();

const emit = defineEmits<{
  /** 保存：校验通过后把表单内容抛给父组件落库 */
  save: [config: ServerConfig];
  /** 取消 */
  cancel: [];
}>();

/** 编辑副本：与列表里的原数据完全隔离 */
const form = ref<ServerConfig>({ ...props.initial });
/** 校验错误：空数组表示通过 */
const errors = ref<string[]>([]);
/** 正在测试连接 */
const testing = ref(false);
/** 测试连接结果；null 表示还没测过 */
const testResult = ref<{ ok: boolean; text: string } | null>(null);

const { mirrors } = useServerActions();
const { servers } = useConfig();

/**
 * 与当前这份配置对得上的探测结果。
 * 共享缓存按 serverId 取值、不比对配置指纹：主机改了以后缓存里还留着旧机器的结果，
 * 直接拿来显示就会把另一台机器的 Java 与 Arthas 版本说成这台机器的。这里用指纹把它挡住。
 */
const matchedSnapshot = computed(() => {
  const entry = mirrors.value[form.value.id];
  if (entry === undefined) return null;
  return entry.fingerprint === fingerprintOf(form.value) ? entry.snapshot : null;
});

/** 这台机器已装的 Arthas 版本（与当前配置对得上时才有）：给「使用版本」做候选提示 */
const installedVersions = computed<string[]>(() => {
  const snapshot = matchedSnapshot.value;
  if (snapshot === null) return [];
  return [...snapshot.env.arthasVersions].sort();
});

/** 表单当前这份内容的指纹：变了就说明刚才的测试结果已经过期 */
const formSignature = computed(
  () => `${fingerprintOf(form.value)}|${form.value.authType}|${form.value.password}|${form.value.passphrase}`,
);

// 表单一改，刚才的测试结果就不作数了：不能拿上一次的成功结论去说现在这份配置
watch(formSignature, () => {
  testResult.value = null;
});

/**
 * 切换认证方式：把另一组的口令清掉。
 * 不清的话，残留的私钥口令会跟着表单一起以明文落进 dbStorage。
 * @param next - 新的认证方式
 */
const onAuthTypeChange = (next: AuthType): void => {
  form.value.authType = next;
  if (next === 'password') form.value.passphrase = '';
  else form.value.password = '';
};

/** 保存：先校验，再查重，通过了才抛给父组件 */
const submit = (): void => {
  const problems = validateServer(form.value);
  // 同一个连接目标（地址、端口、登录用户）不能存两遍：热更新时会被探测两次，同一个 JVM 出现两个节点，替换被执行两遍
  const duplicate = duplicateEndpointOf(servers.value, form.value);
  if (duplicate !== null) {
    problems.push(
      `已存在同一地址、同一登录用户的服务器「${duplicate.name}」，请直接编辑那一条`,
    );
  }
  errors.value = problems;
  if (problems.length > 0) return;
  emit('save', { ...form.value });
};

/**
 * 测试连接：只验证凭据与可达性。
 * 结果就地显示在按钮旁边；缓存里有这台服务器、且与当前配置对得上的探测结果时，把 Java 与 Arthas 版本一并带上。
 */
const runTest = async (): Promise<void> => {
  testing.value = true;
  testResult.value = null;
  try {
    const result = await testConnection({ ...form.value });
    if (!result.ok) {
      // 宿主要么 resolve {ok:true}，要么 reject 并带上真实原因；这条分支是防御性的
      testResult.value = { ok: false, text: '连接失败' };
      return;
    }
    testResult.value = { ok: true, text: testConnectionTextOf(matchedSnapshot.value) };
  } catch (err) {
    testResult.value = { ok: false, text: err instanceof Error ? err.message : String(err) };
  } finally {
    testing.value = false;
  }
};
</script>

<template>
  <form class="card" data-role="server-form" @submit.prevent="submit">
    <div class="form-title">{{ props.title }}</div>

    <ul v-if="errors.length > 0" class="form-errors" data-role="form-errors">
      <li v-for="message in errors" :key="message">· {{ message }}</li>
    </ul>

    <!-- 第一节：连接 -->
    <fieldset class="fsection">
      <legend>连接</legend>
      <div class="fgrid">
        <label class="field">
          <span class="field-label">名称</span>
          <input v-model.trim="form.name" class="inp" data-field="name" placeholder="如：DemoProject 测试机" />
        </label>
        <label class="field">
          <span class="field-label">主机地址</span>
          <input v-model.trim="form.host" class="inp" data-field="host" placeholder="192.168.1.101" />
        </label>
        <label class="field">
          <span class="field-label">SSH 端口</span>
          <input
            v-model.number="form.port"
            class="inp"
            data-field="port"
            type="number"
            min="1"
            max="65535"
          />
        </label>
        <label class="field">
          <span class="field-label">用户名</span>
          <input v-model.trim="form.username" class="inp" data-field="username" placeholder="root" />
        </label>
        <label class="field">
          <span class="field-label">开始时发送文本</span>
          <input
            v-model.trim="form.startText"
            class="inp mono"
            data-field="startText"
            placeholder="su - appuser"
          />
        </label>

        <div class="field">
          <span class="field-label">认证方式</span>
          <span class="radio-row">
            <label class="radio">
              <input type="radio" value="password" :checked="form.authType === 'password'"
                @change="onAuthTypeChange('password')" />密码
            </label>
            <label class="radio">
              <input type="radio" value="privateKey" :checked="form.authType === 'privateKey'"
                @change="onAuthTypeChange('privateKey')" />私钥
            </label>
          </span>
        </div>
        <label v-if="form.authType === 'password'" class="field">
          <span class="field-label">密码</span>
          <input v-model="form.password" class="inp" data-field="password" type="password"
            autocomplete="new-password" />
        </label>
        <template v-else>
          <label class="field">
            <span class="field-label">私钥路径</span>
            <input
              v-model.trim="form.privateKeyPath"
              class="inp"
              data-field="privateKeyPath"
              placeholder="~/.ssh/id_rsa"
            />
          </label>
          <label class="field">
            <span class="field-label">私钥口令</span>
            <input
              v-model="form.passphrase"
              class="inp"
              data-field="passphrase"
              type="password"
              autocomplete="new-password"
            />
          </label>
          <!-- 私钥带口令保护时必须填口令，否则连不上；这里先说明，不等到点连接才报错 -->
          <p class="form-hint" data-role="passphrase-hint">
            私钥口令：私钥文件带口令保护时（ssh-keygen 生成时设过口令）必须填，否则连不上；
            没有口令保护就留空。
          </p>
        </template>
      </div>
      <!-- 「开始时发送文本」的含义与影响：切身份后 $HOME 与属主都跟着变 -->
      <p class="form-hint" data-role="start-text-hint">
        {{
          form.startText.trim() === ''
            ? '开始时发送文本：留空＝命令都以 SSH 登录用户的身份执行'
            : `开始时发送文本：每条远端命令都在「${switchUserOf(form.startText) ?? '（无法识别）'}」的身份下执行，` +
              '该用户的家目录与环境变量都会跟着变'
        }}
      </p>
      <p v-if="form.startText.trim() !== ''" class="form-hint" data-role="start-text-dir-hint">
        切换身份后，「class 上传目录」必须是该用户能写的位置（如 /tmp/xxx 或该用户的家目录）；
        别的用户建的目录，那个用户写不进去。
      </p>
    </fieldset>

    <!-- 第二节：热更新（远端路径与版本） -->
    <fieldset class="fsection">
      <legend>热更新</legend>
      <div class="fgrid">
        <div class="field">
          <span class="field-label">环境</span>
          <span class="radio-row">
            <label class="radio">
              <input type="radio" value="test" :checked="form.env === 'test'" @change="form.env = 'test'" />测试
            </label>
            <label class="radio">
              <input type="radio" value="prod" :checked="form.env === 'prod'" @change="form.env = 'prod'"
                />生产（执行前二次确认）
            </label>
          </span>
        </div>
        <label class="field">
          <span class="field-label">启动 boot 的 java</span>
          <input v-model.trim="form.javaPath" class="inp" data-field="javaPath" placeholder="java" />
        </label>
        <label class="field">
          <span class="field-label">arthas-boot.jar</span>
          <input
            v-model.trim="form.bootJarPath"
            class="inp mono"
            data-field="bootJarPath"
            placeholder="/app/arthas/arthas-boot.jar"
          />
        </label>
        <div class="field">
          <span class="field-label">一并更新 boot jar</span>
          <span class="radio-row">
            <label class="radio">
              <input type="checkbox" v-model="form.updateBootJar" data-field="updateBootJar" />
              推送时用新包里的 arthas-boot.jar 覆盖上面的路径
            </label>
          </span>
        </div>
        <label class="field">
          <span class="field-label">使用版本</span>
          <input
            v-model.trim="form.arthasVersion"
            class="inp"
            data-field="arthasVersion"
            list="arthas-version-candidates"
            placeholder="留空＝自动取 ~/.arthas/lib 下最高版本"
          />
        </label>
        <label class="field">
          <span class="field-label">class 上传目录</span>
          <input
            v-model.trim="form.remoteWorkDir"
            class="inp mono"
            data-field="remoteWorkDir"
            placeholder="/tmp/hotdeploy"
          />
        </label>
      </div>
      <!-- 使用版本的候选项：这台机器已装的版本（探测过才有）；没装过的版本仍可手填 -->
      <datalist id="arthas-version-candidates">
        <option v-for="version in installedVersions" :key="version" :value="version" />
      </datalist>
      <p class="form-hint" data-role="version-hint">
        {{
          installedVersions.length > 0
            ? `这台服务器已装：${installedVersions.join('、')}；留空＝自动取已装的最高版本`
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

    <p class="form-notice">服务器密码以明文保存在 ZTools 本地数据库，请勿在共用设备使用。</p>

    <div class="form-actions">
      <button type="button" class="btn" data-action="test" :disabled="testing" @click="runTest">
        {{ testing ? '测试中…' : '测试连接' }}
      </button>
      <span
        v-if="testResult !== null"
        class="test-result"
        :class="testResult.ok ? 'ok-text' : 'danger-text'"
        data-role="test-result"
      >
        {{ testResult.ok ? '✓' : '✗' }} {{ testResult.text }}
      </span>
      <span class="grow"></span>
      <button type="button" class="btn" data-action="cancel" @click="emit('cancel')">取消</button>
      <button type="submit" class="btn primary" data-action="save">保存</button>
    </div>
  </form>
</template>

<style scoped>
/* 全局样式里 .test-result 用的是 word-break: break-all，
   长英文（Arthas 3.7.3）会被从中间截断，这里改成按词换行 */
.test-result {
  word-break: break-word;
}
</style>
