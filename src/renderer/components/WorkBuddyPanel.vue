<template>
  <div class="wb-root">
    <header class="wb-bar">
      <span class="wb-brand">🤝 {{ t('title') }}</span>
      <button class="wb-btn" type="button" :disabled="busy" @click="refresh">
        {{ busy ? t('refreshing') : t('refresh') }}
      </button>
      <span class="wb-hint">{{ headerHint }}</span>
    </header>

    <div class="wb-body">
      <div class="wb-inner">
        <!-- risk disclaimer (always visible) -->
        <p class="wb-risk">{{ t('riskBanner') }}</p>

        <!-- ============================ connection ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('connSection') }}</h3>

          <p class="wb-line">
            <span class="wb-dot" :class="{ on: state.signedIn && !state.authExpired, expired: state.authExpired }"></span>
            <span>{{ connText }}</span>
            <template v-if="state.signedIn && state.auth">
              <span class="wb-dim"> · {{ accountLine }}</span>
              <span class="wb-dim"> · {{ t('accountSource' + cap(state.auth.source)) }}</span>
            </template>
          </p>
          <p v-if="state.authExpired" class="wb-line wb-error">{{ t('authExpiredHint') }}</p>
          <p v-else-if="!state.signedIn" class="wb-line wb-dim">{{ t('signInHint') }}</p>

          <!-- multi-account list -->
          <h4 class="wb-subh">{{ t('accountsSection') }}</h4>
          <ul v-if="state.accounts.length" class="wb-list">
            <li v-for="a in state.accounts" :key="a.id" class="wb-acct">
              <div class="wb-acct-head">
                <span class="wb-dot" :class="{ on: a.current && !a.expired, expired: a.expired }"></span>
                <span class="wb-acct-name">{{ accountName(a) }}</span>
                <span class="wb-dim wb-acct-meta">{{ accountMeta(a) }}</span>
                <span v-if="a.current" class="wb-row-state on">{{ t('accountCurrentTag') }}</span>
                <span v-if="a.expired" class="wb-row-state">{{ t('accountExpiredTag') }}</span>
              </div>
              <p class="wb-line wb-dim wb-acct-usage">
                <span>{{ accountUsageText(a) }}</span>
                <button
                  v-if="a.usage && (a.usage.windows || []).length"
                  class="wb-link"
                  type="button"
                  @click="toggleUsageDetail(a.id)"
                >
                  {{ usageDetailId === a.id ? t('accountUsageHide') : t('accountUsageDetail') }}
                </button>
              </p>
              <ul v-if="usageDetailId === a.id && a.usage" class="wb-kv">
                <li v-for="(w, i) in a.usage.windows || []" :key="i">
                  <span class="wb-k">{{ localizeWindowName(w.name) }}</span>
                  <span class="wb-v">{{ windowText(w) }}</span>
                </li>
              </ul>
              <div v-if="!a.current || renameId === a.id" class="wb-actions wb-acct-actions">
                <button v-if="!a.current" class="wb-link" type="button" :disabled="loginBusy" @click="useAccount(a.id)">
                  {{ t('accountUse') }}
                </button>
                <button v-if="!a.current" class="wb-link" type="button" :disabled="loginBusy" @click="askRemoveAccount(a.id)">
                  {{ removeConfirmId === a.id ? t('accountRemoveConfirm') : t('accountRemove') }}
                </button>
                <button v-if="!a.current && renameId !== a.id" class="wb-link" type="button" @click="startRename(a)">
                  {{ t('accountRename') }}
                </button>
                <template v-if="renameId === a.id">
                  <input
                    v-model="renameDraft"
                    class="wb-field"
                    type="text"
                    spellcheck="false"
                    :placeholder="t('accountRenamePlaceholder')"
                    @keydown.enter="saveRename"
                    @keydown.esc="cancelRename"
                  />
                  <button class="wb-link" type="button" @click="saveRename">{{ t('accountRenameSave') }}</button>
                  <button class="wb-link" type="button" @click="cancelRename">{{ t('accountRenameCancel') }}</button>
                </template>
              </div>
            </li>
          </ul>
          <p v-else class="wb-line wb-dim">{{ t('accountsEmpty') }}</p>
          <p class="wb-line wb-dim">{{ t('accountAddHint') }}</p>
          <p v-if="desktopMethod" class="wb-line wb-dim">{{ t('accountDesktopSingleton') }}</p>

          <!-- sign-in pending -->
          <div v-if="state.login && state.login.pending" class="wb-pending">
            <p class="wb-line">{{ loginInstructionText }}</p>
            <div class="wb-actions">
              <button v-if="state.login.url" class="wb-link" type="button" @click="reopenLogin">
                {{ t('loginOpenAgain') }}
              </button>
              <button class="wb-btn" type="button" @click="cancelLogin">{{ t('loginCancel') }}</button>
            </div>
          </div>

          <!-- login error -->
          <p v-if="state.login && state.login.error" class="wb-line wb-error">
            {{ loginErrorText(state.login.error) }}
          </p>
          <p v-if="state.login && state.login.sameAccount" class="wb-line wb-dim">{{ t('loginSameAccount') }}</p>

          <!-- methods -->
          <div v-if="!state.login || !state.login.pending" class="wb-methods">
            <div class="wb-actions">
              <button
                v-for="m in oauthButtons"
                :key="m.index"
                class="wb-btn"
                type="button"
                :disabled="loginBusy"
                @click="startOauth(m)"
              >
                {{ methodLabel(m) }}
              </button>
            </div>

            <!-- api key -->
            <div v-if="apiMethod" class="wb-add">
              <input
                v-model="apiKeyDraft"
                class="wb-field"
                type="password"
                autocomplete="off"
                spellcheck="false"
                :placeholder="t('loginApiPlaceholder')"
                @keydown.enter="saveApiKey"
              />
              <button class="wb-btn" type="button" :disabled="!apiKeyDraft.trim() || loginBusy" @click="saveApiKey">
                {{ t('loginApiSave') }}
              </button>
            </div>

            <!-- enterprise domain prompt -->
            <div v-if="enterpriseMethod" class="wb-add">
              <input
                v-model="enterpriseDraft"
                class="wb-field"
                type="text"
                spellcheck="false"
                :placeholder="t('loginEnterprisePlaceholder')"
                @keydown.enter="startEnterprise"
              />
              <button
                class="wb-btn"
                type="button"
                :disabled="!enterpriseDraft.trim() || loginBusy"
                @click="startEnterprise"
              >
                {{ t('loginEnterpriseStart') }}
              </button>
            </div>

            <p v-if="desktopMethod" class="wb-line wb-dim">{{ t('loginDesktopHint') }}</p>

            <div v-if="state.signedIn" class="wb-actions">
              <button class="wb-link wb-danger" type="button" :disabled="loginBusy" @click="logout">
                {{ t('logout') }}
              </button>
            </div>
          </div>

          <!-- options -->
          <template v-if="optionDefs.length">
            <h4 class="wb-subh">{{ t('optionsSection') }}</h4>
            <div class="wb-options">
              <label v-for="o in optionDefs" :key="o.key" class="wb-check-row">
                <input
                  class="wb-check"
                  type="checkbox"
                  :checked="state.options[o.key] === true"
                  @change="setOption(o.key, $event.target.checked)"
                />
                <span class="wb-check-main">
                  <span class="wb-check-title">{{ optionLabel(o) }}</span>
                  <span class="wb-check-desc">{{ optionDescription(o) }}</span>
                </span>
              </label>
            </div>
          </template>
        </section>

        <!-- ============================ models ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('modelsSection') }}</h3>
          <p class="wb-line wb-dim">
            {{ t('modelsSelected', { selected: state.selected.length, total: state.models.length }) }}
            <span> · </span>
            <span>{{ state.live ? t('liveModels') : t('staticModels') }}</span>
          </p>
          <div class="wb-actions">
            <button class="wb-link" type="button" :disabled="modelsBusy" @click="selectAll">{{ t('selectAll') }}</button>
            <button class="wb-link" type="button" :disabled="modelsBusy" @click="selectNone">{{ t('selectNone') }}</button>
            <button class="wb-btn" type="button" :disabled="modelsBusy" @click="refreshModels">
              {{ modelsBusy ? t('refreshing') : t('refreshModels') }}
            </button>
          </div>
          <p v-if="state.liveError" class="wb-line wb-error">
            {{ t('liveErrorLine', { error: localizeError(state.liveError) }) }}
          </p>

          <template v-if="state.models.length">
            <p v-if="groupHintKey" class="wb-line wb-dim">{{ t(groupHintKey) }}</p>
            <p v-if="freeOnlyFiltered" class="wb-line wb-dim">{{ t('modelsFreeOnlyFiltered') }}</p>
            <template v-for="sec in modelSections" :key="sec.key">
              <h4 v-if="sec.title" class="wb-subh">{{ sec.title }}</h4>
              <ul v-if="sec.models.length" class="wb-list">
                <li v-for="m in sec.models" :key="m.id" class="wb-row">
                  <label class="wb-check-row wb-check-row-inline">
                    <input
                      class="wb-check"
                      type="checkbox"
                      :checked="selectedSet.has(m.id)"
                      :disabled="modelsBusy"
                      @change="toggleModel(m.id, $event.target.checked)"
                    />
                    <span class="wb-check-main">
                      <span class="wb-check-title">{{ m.name }} <span class="wb-dim">{{ m.id }}</span></span>
                      <span class="wb-check-desc">{{ modelMeta(m) }}</span>
                    </span>
                  </label>
                  <span v-if="m.free === true" class="wb-tag">{{ t('freeTag') }}</span>
                </li>
              </ul>
            </template>
          </template>
          <p v-else class="wb-line wb-dim">{{ t('noModels') }}</p>

          <template v-if="state.unsupportedModels.length">
            <p class="wb-line wb-dim">{{ claudeNoteText }}</p>
            <ul class="wb-list">
              <li v-for="m in state.unsupportedModels" :key="m.id" class="wb-row wb-row-off">
                <span class="wb-check-main">
                  <span class="wb-check-title">{{ m.name }} <span class="wb-dim">{{ m.id }}</span></span>
                </span>
                <span class="wb-row-state">{{ t('modelUnsupported') }}</span>
              </li>
            </ul>
          </template>
        </section>

        <!-- ============================ wire into MIR ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('wireSection') }}</h3>
          <p class="wb-line wb-dim">{{ gatewayLine }}</p>
          <div class="wb-actions">
            <button class="wb-btn" type="button" :disabled="wireBusy || !canWire" @click="wire">
              {{ t('wireButton') }}
            </button>
            <span class="wb-dim">{{ t('wireDefaultLabel') }}</span>
            <select v-model="defaultModelId" class="wb-field wb-select">
              <option value="">{{ t('wireDefaultNone') }}</option>
              <option v-for="m in selectedModels" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
          </div>
          <p v-if="wireMsg" class="wb-line" :class="{ 'wb-error': wireError }">{{ wireMsg }}</p>
          <p v-if="state.injected && state.injected.modelIds && state.injected.modelIds.length" class="wb-line wb-dim">
            {{ t('wiredCurrent', { count: state.injected.modelIds.length, apiBase: state.injected.apiBase }) }}
            <button class="wb-link wb-danger" type="button" :disabled="wireBusy" @click="unwire">
              {{ t('unwireButton') }}
            </button>
          </p>
          <p v-else class="wb-line wb-dim">{{ t('wiredNone') }}</p>
        </section>

        <!-- ============================ usage / checkin ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('usageSection') }}</h3>
          <div class="wb-actions">
            <button class="wb-btn" type="button" :disabled="usageBusy || Boolean(usageDisabledReason)" @click="loadUsage">
              {{ usageBusy ? t('usageLoading') : t('usageRefresh') }}
            </button>
            <button class="wb-btn" type="button" :disabled="checkinBusy || !state.signedIn" @click="doCheckin">
              {{ checkinBusy ? t('checkinRunning') : t('checkinButton') }}
            </button>
          </div>
          <p v-if="usageDisabledReason" class="wb-line wb-dim">{{ usageDisabledReason }}</p>
          <p v-if="checkinMsg" class="wb-line" :class="{ 'wb-error': checkinError }">{{ checkinMsg }}</p>
          <template v-if="usage">
            <p v-if="usage.error" class="wb-line wb-error">{{ t('errorLine', { error: localizeError(usage.error) }) }}</p>
            <template v-else>
              <p class="wb-line">{{ t('usagePlan', { plan: localizeUsagePlan(usage.plan) || '-' }) }}</p>
              <ul v-if="(usage.windows || []).length" class="wb-kv">
                <li v-for="(w, i) in usage.windows || []" :key="i">
                  <span class="wb-k">{{ localizeWindowName(w.name) }}</span>
                  <span class="wb-v">{{ windowText(w) }}</span>
                </li>
              </ul>
              <p v-else class="wb-line wb-dim">{{ t('usageEmpty') }}</p>
            </template>
          </template>

          <p class="wb-line wb-dim">{{ t('usageSnapshotNote') }}</p>
          <template v-if="state.orphanUsage.length">
            <h4 class="wb-subh">{{ t('usageOrphanTitle') }}</h4>
            <ul class="wb-list">
              <li v-for="o in state.orphanUsage" :key="o.accountId" class="wb-acct">
                <div class="wb-acct-head">
                  <span class="wb-acct-name">{{ o.label || o.accountId }}</span>
                  <span class="wb-dim">{{ t('usageSnapshotAt', { time: formatTime(o.at) }) }}</span>
                  <span class="wb-row-state">{{ t('usageSnapshotStale') }}</span>
                </div>
                <p v-if="o.plan" class="wb-line wb-dim">{{ t('usagePlan', { plan: localizeUsagePlan(o.plan) || '-' }) }}</p>
                <ul v-if="(o.windows || []).length" class="wb-kv">
                  <li v-for="(w, i) in o.windows || []" :key="i">
                    <span class="wb-k">{{ localizeWindowName(w.name) }}</span>
                    <span class="wb-v">{{ windowText(w) }}</span>
                  </li>
                </ul>
              </li>
            </ul>
          </template>
        </section>

        <!-- ============================ token stats ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('statsSection') }}</h3>
          <div class="wb-actions">
            <button class="wb-btn" type="button" :disabled="statsBusy" @click="refreshStats">
              {{ statsBusy ? t('refreshing') : t('statsRefresh') }}
            </button>
          </div>
          <p class="wb-line wb-dim">{{ t('statsNote') }}</p>

          <h4 class="wb-subh">{{ t('statsGatewayTitle') }}</h4>
          <template v-if="gwStats.days.length">
            <p class="wb-line">{{ statsTotalsLine(gwStats.totals) }}</p>
            <p class="wb-line wb-dim">{{ t('statsByDay') }}</p>
            <ul class="wb-kv">
              <li v-for="d in gwStats.days.slice(0, 14)" :key="d.date">
                <span class="wb-k">{{ d.date }}</span>
                <span class="wb-v">{{ bucketLine(d) }}</span>
              </li>
            </ul>
            <p class="wb-line wb-dim">{{ t('statsByModel') }}</p>
            <ul class="wb-kv">
              <li v-for="m in gwStats.byModel" :key="m.model">
                <span class="wb-k">{{ m.model }}</span>
                <span class="wb-v">{{ bucketLine(m) }}</span>
              </li>
            </ul>
            <template v-if="gwStats.byAccount.length">
              <p class="wb-line wb-dim">{{ t('statsByAccount') }}</p>
              <ul class="wb-kv">
                <li v-for="a in gwStats.byAccount" :key="a.accountKey">
                  <span class="wb-k">{{ accountNameById(a.accountKey) }}</span>
                  <span class="wb-v">{{ bucketLine(a) }}</span>
                </li>
              </ul>
            </template>
          </template>
          <p v-else class="wb-line wb-dim">{{ t('statsEmpty') }}</p>

          <h4 class="wb-subh">{{ t('statsLedgerTitle') }}</h4>
          <template v-if="ledgerStats.available">
            <p class="wb-line">{{ statsTotalsLine(ledgerStats.totals) }}</p>
            <p class="wb-line wb-dim">
              <span>{{ t('statsLedgerMatched', { count: ledgerStats.matched }) }}</span>
              <template v-if="ledgerStats.excludedErrors">
                <span> · </span>
                <span>{{ t('statsLedgerExcluded', { count: ledgerStats.excludedErrors }) }}</span>
              </template>
            </p>
            <p class="wb-line wb-dim">{{ t('statsByDay') }}</p>
            <ul class="wb-kv">
              <li v-for="d in ledgerStats.days.slice(0, 14)" :key="d.date">
                <span class="wb-k">{{ d.date }}</span>
                <span class="wb-v">{{ bucketLine(d) }}</span>
              </li>
            </ul>
            <template v-if="ledgerStats.byModel.length">
              <p class="wb-line wb-dim">{{ t('statsByModel') }}</p>
              <ul class="wb-kv">
                <li v-for="m in ledgerStats.byModel" :key="m.model">
                  <span class="wb-k">{{ m.model }}</span>
                  <span class="wb-v">{{ bucketLine(m) }}</span>
                </li>
              </ul>
            </template>
            <template v-if="ledgerStats.bySource.length">
              <p class="wb-line wb-dim">{{ t('statsBySource') }}</p>
              <ul class="wb-kv">
                <li v-for="s in ledgerStats.bySource" :key="s.usageSource">
                  <span class="wb-k">{{ s.usageSource }}</span>
                  <span class="wb-v">{{ bucketLine(s) }}</span>
                </li>
              </ul>
            </template>
          </template>
          <p v-else class="wb-line wb-dim">{{ t('statsLedgerUnavailable', { file: ledgerStats.file }) }}</p>
        </section>

        <!-- ============================ upstream ============================ -->
        <section class="wb-section">
          <h3 class="wb-h">{{ t('upstreamSection') }}</h3>
          <p class="wb-line">{{ upstreamActiveLine }}</p>
          <p class="wb-line wb-dim">{{ t('upstreamNote') }}</p>
          <div class="wb-actions">
            <button class="wb-btn" type="button" :disabled="upstreamBusy" @click="checkUpstream">
              {{ upstreamBusy === 'check' ? t('upstreamChecking') : t('upstreamCheck') }}
            </button>
            <button
              v-if="upstreamUpdateAvailable"
              class="wb-btn"
              type="button"
              :disabled="upstreamBusy"
              @click="installUpstream(null)"
            >
              {{ upstreamBusy === 'install' ? t('upstreamUpgrading') : t('upstreamUpgrade', { version: state.latest.latest }) }}
            </button>
            <button
              v-if="state.upstream.active.source === 'snapshot'"
              class="wb-link"
              type="button"
              :disabled="upstreamBusy"
              @click="activateUpstream('vendor')"
            >
              {{ t('upstreamUseVendor') }}
            </button>
          </div>
          <p v-if="latestLine" class="wb-line wb-dim">{{ latestLine }}</p>
          <p v-if="upstreamMsg" class="wb-line" :class="{ 'wb-error': upstreamError }">{{ upstreamMsg }}</p>

          <ul v-if="state.upstream.snapshots.length" class="wb-list">
            <li v-for="s in state.upstream.snapshots" :key="s.version" class="wb-row">
              <span class="wb-check-main">
                <span class="wb-check-title">v{{ s.version }} <span class="wb-dim">{{ s.lines ? t('snapshotLines', { lines: s.lines }) : '' }}</span></span>
                <span class="wb-check-desc">{{ formatTime(s.installedAt) }}</span>
              </span>
              <span v-if="s.active" class="wb-row-state on">{{ t('upstreamActiveTag') }}</span>
              <template v-else>
                <button class="wb-link" type="button" :disabled="upstreamBusy" @click="activateUpstream(s.version)">
                  {{ t('upstreamUse') }}
                </button>
                <button class="wb-link wb-danger" type="button" :disabled="upstreamBusy" @click="removeSnapshot(s.version)">
                  {{ t('upstreamRemove') }}
                </button>
              </template>
            </li>
          </ul>
          <p v-else class="wb-line wb-dim">{{ t('upstreamNoSnapshots') }}</p>
        </section>

        <p class="wb-footer">{{ t('footerNote') }}</p>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { invoke, notify, onChanged, onLogin, getPluginContext } from '../api';
import {
  t,
  currentLocale,
  localizeError,
  localizeInstruction,
  localizeUsagePlan,
  localizeWindowName,
  localizeCreditDisplay,
  localizeCheckinMessage,
  modelsGroupHintKey
} from '../i18n';
import { groupModelsByFree } from '../../shared/models.js';
import { applyHarnessModels, unwireHarnessModels } from '../harness';
import { ensureHarnessWiring } from '../sync';

const EMPTY_BUCKET = { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

const state = reactive({
  loaded: false,
  signedIn: false,
  authExpired: false,
  auth: null,
  accounts: [],
  currentAccountId: null,
  orphanUsage: [],
  tokenStats: {
    gateway: { updatedAt: null, days: [], totals: { ...EMPTY_BUCKET }, byModel: [], byAccount: [] },
    ledger: { available: false, file: 'acp-usage-ledger.json', matched: 0, excludedErrors: 0, totals: { ...EMPTY_BUCKET }, byModel: [], bySource: [], days: [] }
  },
  login: { pending: false, url: '', instructions: '', error: '', sameAccount: false },
  methods: [],
  options: {},
  optionDefs: [],
  models: [],
  unsupportedModels: [],
  live: false,
  liveError: null,
  selected: [],
  gateway: { running: false, port: 0, apiBase: '', apiKey: '' },
  injected: null,
  upstream: { active: { source: 'vendor', version: '' }, vendor: { version: '' }, snapshots: [] },
  latest: null,
  error: null
});

const busy = ref(false);
const loginBusy = ref(false);
const modelsBusy = ref(false);
const wireBusy = ref(false);
const usageBusy = ref(false);
const checkinBusy = ref(false);
const upstreamBusy = ref('');
const apiKeyDraft = ref('');
const enterpriseDraft = ref('');
const defaultModelId = ref('');
const usage = ref(null);
const usageDetailId = ref('');
const removeConfirmId = ref('');
const renameId = ref('');
const renameDraft = ref('');
const statsBusy = ref(false);
const wireMsg = ref('');
const wireError = ref(false);
const checkinMsg = ref('');
const checkinError = ref(false);
const upstreamMsg = ref('');
const upstreamError = ref(false);

let offChanged = null;
let offLogin = null;

function assignState(next) {
  if (!next || typeof next !== 'object') return;
  Object.assign(state, next);
  state.loaded = true;
  if (state.login) {
    state.login = { pending: false, url: '', instructions: '', error: '', sameAccount: false, ...state.login };
  }
}

async function refresh() {
  busy.value = true;
  try {
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    notify(`WorkBuddy: ${errText(err)}`, 'error');
  } finally {
    busy.value = false;
  }
}

function cap(s) {
  const text = String(s || '');
  return text ? text[0].toUpperCase() + text.slice(1) : 'Browser';
}

const headerHint = computed(() => {
  if (state.error) return localizeError(state.error);
  if (!state.gateway?.running) return t('gatewayDown');
  return `${state.gateway.apiBase}`;
});

const connText = computed(() => {
  if (state.authExpired) return t('authExpired');
  return state.signedIn ? t('signedIn') : t('notSignedIn');
});

const accountLine = computed(() => {
  const a = state.auth;
  if (!a) return '';
  const parts = [];
  if (a.accountId) parts.push(a.accountId);
  if (a.domain) parts.push(a.domain);
  if (a.uidTail) parts.push(t('accountUid', { tail: a.uidTail }));
  if (a.expiresAt) parts.push(t('accountExpires', { time: formatTime(a.expiresAt) }));
  return parts.join(' · ');
});

function accountName(a) {
  if (!a) return '';
  if (a.label) return a.label;
  if (a.accountId) return a.accountId;
  return `${t('accountSource' + cap(a.source))} ${a.id}`;
}

function accountMeta(a) {
  if (!a) return '';
  const parts = [t('accountSource' + cap(a.source))];
  if (a.label && a.accountId) parts.push(a.accountId);
  if (a.domain) parts.push(a.domain);
  if (a.uidTail) parts.push(t('accountUid', { tail: a.uidTail }));
  if (a.expiresAt) parts.push(t('accountExpires', { time: formatTime(a.expiresAt) }));
  return parts.join(' · ');
}

function accountUsageText(a) {
  if (!a) return '';
  if (a.source === 'key') return t('accountUsageApiKey');
  if (!a.usage) return a.expired ? t('accountUsageExpired') : t('accountUsageNever');
  const parts = [];
  if (a.usage.plan) parts.push(localizeUsagePlan(a.usage.plan) || a.usage.plan);
  for (const w of a.usage.windows || []) {
    const name = localizeWindowName(w.name);
    const value = w.display ? localizeCreditDisplay(w.display) : w.balance !== undefined ? String(w.balance) : '';
    if (name || value) parts.push(`${name} ${value}`.trim());
  }
  const when = formatTime(a.usage.at);
  if (a.expired) parts.push(t('accountUsageStale', { time: when }));
  else parts.push(t('accountUsageAt', { time: when }));
  return parts.join(' · ');
}

const usageDisabledReason = computed(() => {
  if (!state.signedIn) return t('usageRefreshNeedAccount');
  const current = (state.accounts || []).find((a) => a.current);
  if (current?.source === 'key') return t('usageRefreshApiKey');
  if (state.authExpired) return t('usageRefreshExpired');
  return '';
});

const gwStats = computed(() => state.tokenStats?.gateway || { updatedAt: null, days: [], totals: EMPTY_BUCKET, byModel: [], byAccount: [] });
const ledgerStats = computed(
  () =>
    state.tokenStats?.ledger || {
      available: false,
      file: 'acp-usage-ledger.json',
      matched: 0,
      excludedErrors: 0,
      totals: EMPTY_BUCKET,
      byModel: [],
      bySource: [],
      days: []
    }
);

function formatNum(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${Math.round((num / 1000000) * 10) / 10}M`;
  if (num >= 1000) return `${Math.round(num / 100) / 10}K`;
  return String(num);
}

function statsTotalsLine(b) {
  const t2 = b || EMPTY_BUCKET;
  return t('statsTotals', {
    calls: t2.calls || 0,
    in: formatNum(t2.in),
    out: formatNum(t2.out),
    cacheRead: formatNum(t2.cacheRead),
    total: formatNum(t2.total)
  });
}

function bucketLine(b) {
  const x = b || EMPTY_BUCKET;
  return `${x.calls || 0} · ${formatNum(x.in)} / ${formatNum(x.out)}`;
}

function accountNameById(accountKey) {
  const key = String(accountKey || '');
  if (!key || key === 'unknown') return t('statsAccountUnknown');
  const found = (state.accounts || []).find((a) => a.id === key);
  if (found) return accountName(found);
  const orphan = (state.orphanUsage || []).find((o) => o.accountId === key);
  if (orphan) return orphan.label || key;
  return key;
}

const oauthButtons = computed(() => state.methods.filter((m) => m.type === 'oauth' && !(m.prompts && m.prompts.length)));
const apiMethod = computed(() => state.methods.find((m) => m.type === 'api') || null);
const enterpriseMethod = computed(() => state.methods.find((m) => m.type === 'oauth' && m.prompts && m.prompts.length) || null);
const desktopMethod = computed(
  () => state.methods.find((m) => m.type === 'oauth' && !(m.prompts && m.prompts.length) && /desktop/i.test(m.label)) || null
);

const optionDefs = computed(() => state.optionDefs || []);

function optionLabel(o) {
  if (!o) return '';
  return currentLocale() === 'zh-CN' ? o.labelZh || o.label || '' : o.label || o.labelZh || '';
}

function optionDescription(o) {
  if (!o) return '';
  return currentLocale() === 'zh-CN' ? o.descriptionZh || o.description || '' : o.description || o.descriptionZh || '';
}

const loginInstructionText = computed(
  () => localizeInstruction(state.login?.instructions) || t('loginPending')
);

const modelGroups = computed(() => groupModelsByFree(state.models || []));

const freeOnlyActive = computed(() => state.options?.free_only === true);

const modelSections = computed(() => {
  const groups = modelGroups.value;
  if (!groups.grouped) return [{ key: 'all', title: '', models: groups.models }];
  const sections = [
    { key: 'free', title: t('modelsFreeGroup', { count: groups.free.length }), models: groups.free }
  ];
  // 「仅免费模型」开启时收费模型不再展示（确实有收费模型被隐藏时才算过滤）
  if (!freeOnlyActive.value) {
    sections.push({ key: 'paid', title: t('modelsPaidGroup', { count: groups.paid.length }), models: groups.paid });
  }
  return sections;
});

const freeOnlyFiltered = computed(
  () => freeOnlyActive.value && modelGroups.value.grouped && modelGroups.value.paid.length > 0
);

const groupHintKey = computed(() =>
  modelsGroupHintKey({
    signedIn: state.signedIn,
    live: Boolean(state.live),
    liveError: state.liveError,
    grouped: modelGroups.value.grouped
  })
);

const selectedSet = computed(() => new Set(state.selected || []));
const selectedModels = computed(() => (state.models || []).filter((m) => selectedSet.value.has(m.id)));

const canWire = computed(() => {
  if (!state.gateway?.running || !state.gateway?.apiBase) return false;
  return selectedSet.value.size > 0;
});

const gatewayLine = computed(() => {
  if (!state.gateway?.running) return t('gatewayDown');
  return t('gatewayLine', { apiBase: state.gateway.apiBase });
});

const claudeNoteText = computed(() => {
  const anyClaude = (state.unsupportedModels || []).some((m) => m.reason === 'claude');
  return anyClaude ? `${t('claudeNote')} ${t('speechNote')}` : t('speechNote');
});

const upstreamActiveLine = computed(() => {
  const active = state.upstream?.active || {};
  const source = active.source === 'snapshot' ? t('upstreamSourceSnapshot') : t('upstreamSourceVendor');
  const vendor = state.upstream?.vendor?.version || '-';
  return `${t('upstreamActive', { version: active.version || '-', source })} · ${t('upstreamVendor', { version: vendor })}`;
});

const upstreamUpdateAvailable = computed(() => Boolean(state.latest?.updateAvailable && state.latest?.latest));

const latestLine = computed(() => {
  const latest = state.latest;
  if (!latest) return t('upstreamLatestNone');
  if (!latest.updateAvailable) return t('upstreamLatestSame', { version: latest.latest });
  return t('upstreamLatestNew', { version: latest.latest });
});

function errText(err) {
  return localizeError(err?.message ?? String(err));
}

function methodLabel(method) {
  // 企业版登录的 label 里也带 "(browser)"：必须先判企业版，否则会被误判成浏览器登录
  if (method.prompts && method.prompts.length) return t('loginEnterprise');
  if (/enterprise|企业/i.test(method.label || '')) return t('loginEnterprise');
  if (/desktop/i.test(method.label || '')) return t('loginDesktop');
  if (method.type === 'api') return t('loginApi');
  if (/browser/i.test(method.label || '')) return t('loginBrowser');
  return method.label;
}

function loginErrorText(error) {
  const text = localizeError(error);
  // 已经说清楚该改用「浏览器登录」的，不再重复追加桌面端提示
  if (/桌面端/.test(text) && !/浏览器登录/.test(text) && !state.signedIn) {
    return `${t('loginFailed', { error: text })} · ${t('desktopMissingDesktop')}`;
  }
  return t('loginFailed', { error: text });
}

function modelMeta(m) {
  const parts = [];
  if (m.contextWindow) parts.push(t('modelContext', { n: formatTokens(m.contextWindow) }));
  if (m.maxTokens) parts.push(t('modelOutput', { n: formatTokens(m.maxTokens) }));
  if (m.reasoning) parts.push(t('modelReasoning'));
  if (m.supportsImages) parts.push(t('modelVision'));
  // 免费模型（rate === 0）不显示倍率；收费模型按实际倍率显示
  if (typeof m.rate === 'number' && Number.isFinite(m.rate) && m.rate > 0) parts.push(`x${m.rate}`);
  return parts.join(' · ');
}

function formatTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1000000) return `${Math.round((num / 1000000) * 10) / 10}M`;
  if (num >= 1000) return `${Math.round(num / 1000)}K`;
  return String(num);
}

function formatTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return String(ts);
  }
}

function windowText(w) {
  const parts = [];
  if (w.display) parts.push(localizeCreditDisplay(w.display));
  else if (w.balance !== undefined) parts.push(String(w.balance));
  if (w.resetsAt) parts.push(`→ ${formatTime(w.resetsAt)}`);
  if (w.runsOutAt) parts.push(`${t('usageRunsOut')} ${formatTime(w.runsOutAt)}`);
  return parts.join(' · ') || t('usageWindowFallback');
}

// ---- actions ----------------------------------------------------------------------

async function startOauth(method) {
  loginBusy.value = true;
  try {
    await invoke('workbuddy:login:start', { index: method.index });
  } catch (err) {
    notify(t('loginFailed', { error: errText(err) }), 'error');
  } finally {
    loginBusy.value = false;
  }
}

async function startEnterprise() {
  const domain = enterpriseDraft.value.trim();
  if (!domain || !enterpriseMethod.value) return;
  loginBusy.value = true;
  try {
    await invoke('workbuddy:login:start', {
      index: enterpriseMethod.value.index,
      inputs: { [enterpriseMethod.value.prompts?.[0]?.key || 'domain']: domain }
    });
  } catch (err) {
    notify(t('loginFailed', { error: errText(err) }), 'error');
  } finally {
    loginBusy.value = false;
  }
}

async function reopenLogin() {
  try {
    await invoke('workbuddy:login:reopen');
  } catch (err) {
    notify(errText(err), 'error');
  }
}

async function cancelLogin() {
  try {
    await invoke('workbuddy:login:cancel');
  } catch (err) {
    notify(errText(err), 'error');
  }
}

async function saveApiKey() {
  const key = apiKeyDraft.value.trim();
  if (!key) return;
  loginBusy.value = true;
  try {
    await invoke('workbuddy:login:api', { key });
    apiKeyDraft.value = '';
    notify(t('signedIn'), 'success');
  } catch (err) {
    notify(t('loginFailed', { error: errText(err) }), 'error');
  } finally {
    loginBusy.value = false;
  }
}

async function logout() {
  loginBusy.value = true;
  try {
    await invoke('workbuddy:logout');
    usage.value = null;
    checkinMsg.value = '';
    usageDetailId.value = '';
    // 退出后仍要看到该账号上次的额度快照 → 重新拉一次状态
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    loginBusy.value = false;
  }
}

async function setOption(key, value) {
  try {
    assignState(await invoke('workbuddy:option:set', { key, value }));
  } catch (err) {
    notify(errText(err), 'error');
  }
}

async function refreshModels() {
  modelsBusy.value = true;
  try {
    assignState(await invoke('workbuddy:models:refresh'));
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    modelsBusy.value = false;
  }
}

async function persistSelection(ids) {
  modelsBusy.value = true;
  try {
    assignState(await invoke('workbuddy:select:set', { ids }));
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    modelsBusy.value = false;
  }
}

function toggleModel(id, checked) {
  const next = new Set(state.selected || []);
  if (checked) next.add(id);
  else next.delete(id);
  void persistSelection([...next]);
}

function selectAll() {
  void persistSelection((state.models || []).map((m) => m.id));
}

function selectNone() {
  void persistSelection([]);
}

async function wire() {
  wireMsg.value = '';
  wireError.value = false;
  if (!state.signedIn) {
    wireError.value = true;
    wireMsg.value = t('wiredNeedLogin');
    return;
  }
  if (!selectedModels.value.length) {
    wireError.value = true;
    wireMsg.value = t('wiredNeedSelection');
    return;
  }
  if (!state.gateway?.apiBase || !state.gateway?.apiKey) {
    wireError.value = true;
    wireMsg.value = t('wiredNeedGateway');
    return;
  }
  wireBusy.value = true;
  try {
    const result = await applyHarnessModels({
      apiBase: state.gateway.apiBase,
      apiKey: state.gateway.apiKey,
      models: selectedModels.value,
      defaultModelId: defaultModelId.value || null
    });
    await invoke('workbuddy:injected:record', {
      apiBase: state.gateway.apiBase,
      modelIds: selectedModels.value.map((m) => m.id)
    });
    let msg = t('wiredOk', { count: result.added.length });
    if (result.removed.length) msg += t('wiredRemoved', { count: result.removed.length });
    wireMsg.value = msg;
    notify(msg, 'success');
  } catch (err) {
    wireError.value = true;
    wireMsg.value = t('wiredError', { error: errText(err) });
  } finally {
    wireBusy.value = false;
  }
}

async function unwire() {
  wireBusy.value = true;
  wireMsg.value = '';
  wireError.value = false;
  try {
    const res = await unwireHarnessModels();
    await invoke('workbuddy:injected:record', { apiBase: '', modelIds: [] });
    wireMsg.value = t('wiredRemoved', { count: res.removed.length }).trim();
  } catch (err) {
    wireError.value = true;
    wireMsg.value = t('wiredError', { error: errText(err) });
  } finally {
    wireBusy.value = false;
  }
}

async function loadUsage() {
  usageBusy.value = true;
  try {
    usage.value = await invoke('workbuddy:usage');
    // 额度读取会写快照 → 刷新状态里的账号额度摘要
    try {
      assignState(await invoke('workbuddy:state'));
    } catch {
      // ignore
    }
  } catch (err) {
    usage.value = { error: errText(err) };
  } finally {
    usageBusy.value = false;
  }
}

function toggleUsageDetail(id) {
  usageDetailId.value = usageDetailId.value === id ? '' : id;
}

async function useAccount(id) {
  loginBusy.value = true;
  try {
    await invoke('workbuddy:account:select', { accountId: id });
    usage.value = null;
    checkinMsg.value = '';
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    loginBusy.value = false;
  }
}

async function askRemoveAccount(id) {
  if (removeConfirmId.value !== id) {
    removeConfirmId.value = id;
    return;
  }
  removeConfirmId.value = '';
  loginBusy.value = true;
  try {
    await invoke('workbuddy:account:remove', { accountId: id });
    if (usageDetailId.value === id) usageDetailId.value = '';
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    loginBusy.value = false;
  }
}

function startRename(a) {
  renameId.value = a.id;
  renameDraft.value = a.label || '';
  removeConfirmId.value = '';
}

function cancelRename() {
  renameId.value = '';
  renameDraft.value = '';
}

async function saveRename() {
  const id = renameId.value;
  if (!id) return;
  try {
    await invoke('workbuddy:account:rename', { accountId: id, label: renameDraft.value });
    cancelRename();
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    notify(errText(err), 'error');
  }
}

async function refreshStats() {
  statsBusy.value = true;
  try {
    const stats = await invoke('workbuddy:stats');
    if (stats) state.tokenStats = stats;
  } catch (err) {
    notify(errText(err), 'error');
  } finally {
    statsBusy.value = false;
  }
}

function checkinText(res) {
  const outcome = res?.outcome || 'failed';
  const message = localizeCheckinMessage(res?.message || '');
  const credit = Number(res?.credit);
  const streak = Number(res?.streak);
  const hasCredit = Number.isFinite(credit) && credit > 0;
  const hasStreak = Number.isFinite(streak) && streak > 0;
  if (outcome === 'claimed') {
    if (hasCredit && hasStreak) return t('checkinClaimedDetail', { credit, streak });
    if (hasCredit) return t('checkinClaimedCredit', { credit });
    if (hasStreak) return t('checkinClaimedStreak', { streak });
    return t('checkinClaimedPlain');
  }
  if (outcome === 'done') return t('checkinDone');
  if (outcome === 'ineligible') {
    return message ? t('checkinWithDetail', { label: t('checkinIneligible'), message }) : t('checkinIneligible');
  }
  if (outcome === 'inactive') {
    return message ? t('checkinWithDetail', { label: t('checkinInactive'), message }) : t('checkinInactive');
  }
  return t('checkinFailed', { message: message || t('checkinFailedUnknown') });
}

async function doCheckin() {
  checkinBusy.value = true;
  checkinMsg.value = '';
  checkinError.value = false;
  try {
    const res = await invoke('workbuddy:checkin');
    checkinMsg.value = checkinText(res);
    const outcome = res?.outcome || 'failed';
    checkinError.value = outcome !== 'claimed' && outcome !== 'done';
  } catch (err) {
    checkinError.value = true;
    checkinMsg.value = t('checkinFailed', { message: errText(err) });
  } finally {
    checkinBusy.value = false;
  }
}

async function checkUpstream() {
  upstreamBusy.value = 'check';
  upstreamMsg.value = '';
  upstreamError.value = false;
  try {
    const res = await invoke('workbuddy:upstream:check');
    state.latest = res;
  } catch (err) {
    upstreamError.value = true;
    upstreamMsg.value = t('upstreamInstallError', { error: errText(err) });
  } finally {
    upstreamBusy.value = '';
  }
}

async function installUpstream(version) {
  upstreamBusy.value = 'install';
  upstreamMsg.value = '';
  upstreamError.value = false;
  try {
    const target = version || state.latest?.latest || null;
    const res = await invoke('workbuddy:upstream:install', target ? { version: target } : {});
    upstreamMsg.value = t('upstreamUpgraded', { version: res.version });
    notify(upstreamMsg.value, 'success');
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    upstreamError.value = true;
    upstreamMsg.value = t('upstreamInstallError', { error: errText(err) });
  } finally {
    upstreamBusy.value = '';
  }
}

async function activateUpstream(version) {
  upstreamBusy.value = 'activate';
  upstreamMsg.value = '';
  upstreamError.value = false;
  try {
    const res = await invoke('workbuddy:upstream:activate', version === 'vendor' ? { vendor: true } : { version });
    upstreamMsg.value = t('upstreamUpgraded', { version: res.version });
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    upstreamError.value = true;
    upstreamMsg.value = t('upstreamInstallError', { error: errText(err) });
  } finally {
    upstreamBusy.value = '';
  }
}

async function removeSnapshot(version) {
  upstreamBusy.value = 'remove';
  upstreamMsg.value = '';
  upstreamError.value = false;
  try {
    await invoke('workbuddy:upstream:remove', { version });
    assignState(await invoke('workbuddy:state'));
  } catch (err) {
    upstreamError.value = true;
    upstreamMsg.value = t('upstreamInstallError', { error: errText(err) });
  } finally {
    upstreamBusy.value = '';
  }
}

onMounted(async () => {
  offChanged = onChanged((next) => assignState(next));
  offLogin = onLogin((next) => {
    state.login = { pending: false, url: '', instructions: '', error: '', sameAccount: false, ...next };
    if (!next.pending && !next.error) {
      // 登录成功 / 结束 → 刷新完整状态
      void refresh();
    }
  });
  await refresh();
  // 端口漂移 / 重新启用后的自动对齐
  try {
    const res = await ensureHarnessWiring(state);
    if (res) await refresh();
  } catch (err) {
    getPluginContext()?.logger?.warn?.(`[mir-workbuddy] harness auto-sync failed: ${err?.message || err}`);
  }
});

onBeforeUnmount(() => {
  try {
    offChanged?.();
  } catch {
    // ignore
  }
  try {
    offLogin?.();
  } catch {
    // ignore
  }
});
</script>
