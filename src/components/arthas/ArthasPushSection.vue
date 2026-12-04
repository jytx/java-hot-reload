<script setup lang="ts">
/**
 * @file Arthas 页的「推送并安装」区：勾选服务器、显示每台会做什么、推送结果与进度
 *
 * 每台服务器显示的「已装版本 / 将采取的动作」由页根组件推导（arthas-format.ts 的 planPush）：
 * 已装同版本的直接跳过，其余安装；探测失败的机器显示探测失败的原因，不冒充「未安装」。
 * 推送进度由 preload 经 hr:download 事件推送（stage 为 push），事件里带着目标服务器的 id，
 * 所以进度按服务器分别显示。
 */
import { computed } from 'vue';
import type { PushResult } from '../../types/host';
import { pushResultView, type ProgressView, type ServerPushPlan } from './arthas-format';

/** 组件的属性 */
export interface PushSectionProps {
  /** 每台服务器的推送计划（顺序即服务器的顺序） */
  plans: readonly ServerPushPlan[];
  /** 要推送的版本；空串表示还没在本地包库里选 */
  packageVersion: string;
  /** 已勾选的服务器 id */
  selectedServerIds: readonly string[];
  /** 推送结果（每台一条） */
  results: readonly PushResult[];
  /** 各服务器的推送进度（serverId → 进度） */
  progress: Readonly<Record<string, ProgressView>>;
  /** 正在推送 */
  pushing: boolean;
  /** 正在探测服务器（探测时「重新探测」按钮不可连点） */
  probing: boolean;
  /** 推送失败的原因；没有则 null */
  error: string | null;
  /** 推送完成后要提醒的事（如库装上了但 boot jar 大版本对不上）；没有则 null */
  notice: string | null;
}

const props = defineProps<PushSectionProps>();

const emit = defineEmits<{
  (event: 'toggle', serverId: string): void;
  (event: 'push'): void;
  (event: 'reprobe'): void;
}>();

/** 渲染一行服务器要的全部数据：结果、结果徽标、进度都在这里算一次，不在模板里反复 find */
interface PushRow {
  readonly plan: ServerPushPlan;
  /** 推送失败的原因；没有则 null */
  readonly error: string | null;
  /** 结果徽标的文字与色调；还没推送到这台时为 null */
  readonly badge: { readonly text: string; readonly tone: 'ok' | 'info' | 'danger' } | null;
  /** 这台服务器的推送进度；没有则 null */
  readonly progress: ProgressView | null;
}

const rows = computed<PushRow[]>(() =>
  props.plans.map((plan) => {
    const result = props.results.find((item) => item.serverId === plan.serverId);
    return {
      plan,
      error: result?.error ?? null,
      badge: pushResultView(result),
      progress: props.progress[plan.serverId] ?? null,
    };
  }),
);

/**
 * 勾选的目标里有没有推送前要确认的服务器
 *
 * 有的话推送区要说明白「点推送会先弹确认框」——否则行上的「需确认」徽标无处可去，
 * 用户不知道要确认什么、到哪去确认。
 */
const hasConfirmTarget = computed(() =>
  props.plans.some(
    (plan) => plan.needsConfirm && props.selectedServerIds.includes(plan.serverId),
  ),
);
</script>

<template>
  <fieldset class="fsection">
    <legend>推送并安装</legend>

    <div class="between arthas-push-head">
      <span class="muted">
        <template v-if="props.packageVersion === ''">先在本地包库里选一个要推送的包</template>
        <template v-else>推送版本 {{ props.packageVersion }}</template>
      </span>
      <button
        id="arthas-reprobe"
        class="btn mini"
        type="button"
        :disabled="props.probing"
        @click="emit('reprobe')"
      >
        {{ props.probing ? '探测中…' : '重新探测' }}
      </button>
    </div>

    <p v-if="props.error" class="form-errors">{{ props.error }}</p>
    <!-- 推送完成后的提醒：库装上了不等于能用了（boot jar 大版本对不上时热更新仍会失败） -->
    <p v-if="props.notice" class="form-notice" data-role="push-notice">{{ props.notice }}</p>

    <div class="arthas-push-list">
      <div v-for="row in rows" :key="row.plan.serverId" class="arthas-push-item">
        <div class="push-row">
          <label class="check">
            <input
              type="checkbox"
              :value="row.plan.serverId"
              :checked="props.selectedServerIds.includes(row.plan.serverId)"
              @change="emit('toggle', row.plan.serverId)"
            />
            {{ row.plan.serverName }}
          </label>
          <span
            v-if="row.plan.needsConfirm"
            class="badge warn"
            title="这台服务器开启了「提交前对比」：点下面的「推送并安装」时会先弹确认框，确认后才推送"
          >
            推送需确认
          </span>
          <span class="push-why">{{ row.plan.reason }}</span>
          <span v-if="row.badge" class="badge push-result" :class="row.badge.tone">{{ row.badge.text }}</span>
        </div>
        <p v-if="row.error" class="form-errors">{{ row.error }}</p>
        <p v-if="row.plan.warning" class="form-notice">{{ row.plan.warning }}</p>
        <div v-if="props.pushing && row.progress" class="progress-line arthas-progress">
          <span class="muted">进度</span>
          <span class="progress"><i :style="{ width: `${row.progress.percent}%` }" /></span>
          <span class="muted">
            {{ row.progress.percent }}%　{{ row.progress.sizeText }} → {{ row.plan.serverName }}
          </span>
        </div>
      </div>
    </div>

    <!-- 勾了要确认的服务器就说清楚在哪确认：点「推送并安装」会先弹框 -->
    <p v-if="hasConfirmTarget" class="form-hint">
      勾选的服务器里有开了「提交前对比」的：点下面的「推送并安装」时会先弹确认框，确认后才推送
    </p>

    <p class="form-hint">
      安装位置：登录用户的 ~/.arthas/lib/<版本>/arthas；boot jar 默认已存在不覆盖，
      服务器配置里开了「一并更新 boot jar」才会替换（替换前自动备份）
    </p>
  </fieldset>
</template>

<style scoped>
/* 服务器列表与上面的标题行之间留白 */
.arthas-push-head {
  margin-bottom: 6px;
}

.arthas-push-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.arthas-push-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.arthas-progress {
  margin-top: 4px;
}
</style>
