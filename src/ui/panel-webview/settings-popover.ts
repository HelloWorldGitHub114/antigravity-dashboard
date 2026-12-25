import type { UsageAccountInfo } from '../../contracts/index.ts';
import {
  DEFAULT_INLINE_BAR_PREFS,
  DEFAULT_MONITOR_PREFS,
  INLINE_BAR_PREFERENCE_KEYS,
  resolveInlineBarPrefs,
  resolveMonitorPrefs,
  resolveTokenUnit,
  type InlineBarPreferenceKey,
  type LanguageCode,
  type PreferencesSnapshot,
  type PreferencesUpdateInput,
  type ResolvedInlineBarPrefs,
  type ResolvedMonitorPrefs,
  type TokenUnitMode,
} from '../../contracts/preferences.ts';
import { setAttr, setHidden, setText } from '../../shared/dom.ts';
import type { DashboardI18n } from '../i18n/index.ts';
import { createFontScaleControls, type FontScaleValues } from '../shared/font-popover.ts';

export interface DebugLaunchUiState {
  enabled: boolean;
  configured?: boolean;
  activePortPresent?: boolean;
  integrationState?: string | null;
  platform?: string | null;
  busy?: boolean;
  error?: string | null;
}

export interface RecordingAccountUiState {
  active: string | null;
  selected: string | null;
  localMode?: boolean;
  accounts: UsageAccountInfo[];
  busy?: boolean;
  error?: string | null;
  notice?: string | null;
}

export interface SettingsPopoverOptions {
  trigger: HTMLButtonElement;
  mountRoot: HTMLElement;
  language: DashboardI18n;
  initialPreferences?: Partial<PreferencesSnapshot> | null;
  onFontChange: (update: PreferencesUpdateInput, nextState: FontScaleValues) => void | Promise<void>;
  onSelectLanguage: (lang: LanguageCode) => void | Promise<void>;
  onToggleDebugLaunch: (nextEnabled: boolean) => void | Promise<void>;
  onRefreshDebugLaunch?: () => void | Promise<void>;
  onSelectRecordingAccount?: (scope: string | null) => void | Promise<void>;
  onAddRecordingAccount?: (identifier: string) => void | Promise<void>;
  onMonitorPrefsChange?: (update: PreferencesUpdateInput) => void | Promise<void>;
}

export interface SettingsPopoverHandle {
  element: HTMLDivElement;
  syncPreferences: (prefs?: Partial<PreferencesSnapshot> | null) => void;
  syncDebugLaunch: (next: Partial<DebugLaunchUiState>) => void;
  syncRecordingAccount: (next: Partial<RecordingAccountUiState>) => void;
  syncLanguage: (lang?: LanguageCode, saveError?: boolean) => void;
  localize: () => void;
  close: () => void;
  dispose: () => void;
}

/**
 * Anchored gear-settings dropdown popover containing:
 * 1) Method 1 toggle (opt-in OS shortcut debug-flag injection, default OFF)
 * 2) Language selector (`zh-CN` / `en`)
 * 3) Font-size scale steppers (Usage modal, Sidebar, Bottom card)
 */
export function createSettingsPopover(options: SettingsPopoverOptions): SettingsPopoverHandle {
  const {
    trigger,
    mountRoot,
    language,
    onFontChange,
    onSelectLanguage,
    onToggleDebugLaunch,
    onRefreshDebugLaunch,
    onSelectRecordingAccount,
    onAddRecordingAccount,
    onMonitorPrefsChange,
  } = options;
  const doc = trigger.ownerDocument;
  const t = language.t;

  const accountState: RecordingAccountUiState = {
    active: null,
    selected: null,
    localMode: false,
    accounts: [],
    busy: false,
    error: null,
    notice: null,
  };

  const debugState: DebugLaunchUiState = {
    enabled: Boolean(
      options.initialPreferences &&
        !('error' in options.initialPreferences) &&
        'debugLaunchEnabled' in options.initialPreferences &&
        options.initialPreferences.debugLaunchEnabled === true,
    ),
    configured: false,
    activePortPresent: false,
    integrationState: null,
    platform: null,
    busy: false,
    error: null,
  };
  let languageSaveError = false;

  const popover = doc.createElement('div');
  popover.id = 'settings-popover';
  popover.className = 'settings-popover';
  popover.setAttribute('popover', 'manual');
  popover.setAttribute('role', 'dialog');

  // --- Section 1: Method 1 Bottom Bar Debug Launch Toggle ---
  const debugSection = doc.createElement('div');
  debugSection.className = 'settings-section settings-debug-section';

  const debugRow = doc.createElement('div');
  debugRow.className = 'settings-row';

  const debugCopy = doc.createElement('div');
  debugCopy.className = 'settings-copy';
  const debugTitle = doc.createElement('span');
  debugTitle.className = 'settings-row-title';
  const debugDesc = doc.createElement('span');
  debugDesc.className = 'settings-row-desc';
  debugCopy.append(debugTitle, debugDesc);

  const debugToggle = doc.createElement('button');
  debugToggle.id = 'debug-launch-toggle';
  debugToggle.type = 'button';
  debugToggle.className = 'settings-switch';
  debugToggle.setAttribute('role', 'switch');
  debugToggle.setAttribute('aria-checked', String(debugState.enabled));
  const thumb = doc.createElement('span');
  thumb.className = 'settings-switch-thumb';
  debugToggle.append(thumb);
  debugToggle.addEventListener('click', () => {
    if (debugState.busy) return;
    void onToggleDebugLaunch(!debugState.enabled);
  });

  debugRow.append(debugCopy, debugToggle);
  const debugStatusEl = doc.createElement('p');
  debugStatusEl.id = 'debug-launch-status';
  debugStatusEl.className = 'settings-debug-status';
  debugStatusEl.setAttribute('role', 'status');
  debugSection.append(debugRow, debugStatusEl);

  const div1 = doc.createElement('div');
  div1.className = 'settings-divider';

  // --- Section 1b: Recording Account Selector & Add Account ---
  const accountSection = doc.createElement('div');
  accountSection.className = 'settings-section settings-account-section';

  const accountCopy = doc.createElement('div');
  accountCopy.className = 'settings-copy';
  const accountTitle = doc.createElement('span');
  accountTitle.className = 'settings-row-title';
  const accountDesc = doc.createElement('span');
  accountDesc.className = 'settings-row-desc';
  accountCopy.append(accountTitle, accountDesc);

  const accountControls = doc.createElement('div');
  accountControls.className = 'settings-account-controls';

  const accountSelect = doc.createElement('select');
  accountSelect.id = 'recording-account-select';
  accountSelect.className = 'settings-account-select';
  accountSelect.addEventListener('change', () => {
    if (accountState.busy) return;
    const val = accountSelect.value;
    void onSelectRecordingAccount?.(val === 'auto' || !val ? null : val);
  });

  const accountAddToggle = doc.createElement('button');
  accountAddToggle.id = 'recording-account-add-toggle';
  accountAddToggle.type = 'button';
  accountAddToggle.className = 'settings-account-btn';

  const accountAddForm = doc.createElement('div');
  accountAddForm.id = 'recording-account-add-form';
  accountAddForm.className = 'settings-account-add-form';
  accountAddForm.hidden = true;

  const accountInput = doc.createElement('input');
  accountInput.id = 'recording-account-input';
  accountInput.type = 'text';
  accountInput.className = 'settings-account-input';
  accountInput.autocomplete = 'off';

  const accountAddActions = doc.createElement('div');
  accountAddActions.className = 'settings-account-add-actions';

  const accountCancelBtn = doc.createElement('button');
  accountCancelBtn.id = 'recording-account-cancel-btn';
  accountCancelBtn.type = 'button';
  accountCancelBtn.className = 'settings-account-btn';

  const accountSaveBtn = doc.createElement('button');
  accountSaveBtn.id = 'recording-account-save-btn';
  accountSaveBtn.type = 'button';
  accountSaveBtn.className = 'settings-account-btn is-primary';

  const submitNewAccount = (): void => {
    if (accountState.busy) return;
    const raw = accountInput.value.trim();
    if (!raw) {
      accountInput.focus();
      return;
    }
    void Promise.resolve(onAddRecordingAccount?.(raw)).then(() => {
      accountInput.value = '';
      accountAddForm.hidden = true;
    });
  };

  accountAddToggle.addEventListener('click', () => {
    accountAddForm.hidden = !accountAddForm.hidden;
    if (!accountAddForm.hidden) accountInput.focus();
  });
  accountCancelBtn.addEventListener('click', () => {
    accountInput.value = '';
    accountAddForm.hidden = true;
  });
  accountSaveBtn.addEventListener('click', submitNewAccount);
  accountInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitNewAccount();
    }
  });

  accountAddActions.append(accountCancelBtn, accountSaveBtn);
  accountAddForm.append(accountInput, accountAddActions);
  accountControls.append(accountSelect, accountAddToggle);

  const accountStatusEl = doc.createElement('p');
  accountStatusEl.id = 'recording-account-status';
  accountStatusEl.className = 'settings-debug-status';
  accountStatusEl.setAttribute('role', 'status');

  accountSection.append(accountCopy, accountControls, accountAddForm, accountStatusEl);

  const divAccount = doc.createElement('div');
  divAccount.className = 'settings-divider';

  // --- Section 2: Language Segmented Control ---
  const langSection = doc.createElement('div');
  langSection.className = 'settings-section';
  const langRow = doc.createElement('div');
  langRow.className = 'settings-row settings-lang-row';
  const langTitle = doc.createElement('span');
  langTitle.className = 'settings-row-title';

  const langGroup = doc.createElement('div');
  langGroup.id = 'language-selector';
  langGroup.className = 'lang-seg';
  langGroup.setAttribute('role', 'group');

  const btnZh = doc.createElement('button');
  btnZh.id = 'lang-opt-zh';
  btnZh.type = 'button';
  btnZh.className = 'lang-pill';
  btnZh.dataset.lang = 'zh-CN';
  btnZh.textContent = '简体中文';
  btnZh.addEventListener('click', () => {
    void onSelectLanguage('zh-CN');
  });

  const btnEn = doc.createElement('button');
  btnEn.id = 'lang-opt-en';
  btnEn.type = 'button';
  btnEn.className = 'lang-pill';
  btnEn.dataset.lang = 'en';
  btnEn.textContent = 'English';
  btnEn.addEventListener('click', () => {
    void onSelectLanguage('en');
  });

  langGroup.append(btnZh, btnEn);
  langRow.append(langTitle, langGroup);

  const langErrorEl = doc.createElement('p');
  langErrorEl.id = 'language-save-error';
  langErrorEl.className = 'settings-lang-error';
  langErrorEl.setAttribute('role', 'status');
  langErrorEl.hidden = true;

  let tokenUnitState: TokenUnitMode = resolveTokenUnit(
    options.initialPreferences &&
      !('error' in options.initialPreferences) &&
      'tokenUnit' in options.initialPreferences
      ? options.initialPreferences.tokenUnit
      : undefined,
  );
  const tokenUnitRow = doc.createElement('div');
  tokenUnitRow.className = 'settings-row settings-lang-row';
  const tokenUnitTitle = doc.createElement('span');
  tokenUnitTitle.className = 'settings-row-title';
  const tokenUnitGroup = doc.createElement('div');
  tokenUnitGroup.id = 'token-unit-selector';
  tokenUnitGroup.className = 'lang-seg';
  tokenUnitGroup.setAttribute('role', 'group');

  const unitButtons: Array<{ mode: TokenUnitMode; el: HTMLButtonElement }> = (
    ['international', 'chinese', 'auto'] as const
  ).map((mode) => {
    const btn = doc.createElement('button');
    btn.id = `token-unit-${mode}`;
    btn.type = 'button';
    btn.className = 'lang-pill';
    btn.dataset.unit = mode;
    btn.addEventListener('click', () => {
      if (tokenUnitState === mode) return;
      tokenUnitState = mode;
      syncTokenUnit();
      void onMonitorPrefsChange?.({ tokenUnit: mode });
    });
    tokenUnitGroup.append(btn);
    return { mode, el: btn };
  });

  const syncTokenUnit = (): void => {
    for (const item of unitButtons) {
      const active = tokenUnitState === item.mode;
      setAttr(item.el, 'aria-pressed', String(active));
      item.el.classList.toggle('is-active', active);
    }
  };

  tokenUnitRow.append(tokenUnitTitle, tokenUnitGroup);
  langSection.append(langRow, tokenUnitRow, langErrorEl);

  const div2 = doc.createElement('div');
  div2.className = 'settings-divider';

  // --- Section 3: Font Scale Steppers ---
  const fontSection = doc.createElement('div');
  fontSection.className = 'settings-section settings-font-section';
  const fontControls = createFontScaleControls({
    doc,
    mountRoot,
    getLanguage: () => language.language,
    initial: options.initialPreferences ?? null,
    onChange: onFontChange,
  });
  fontSection.append(fontControls.headElement, fontControls.rowsElement);

  const div3 = doc.createElement('div');
  div3.className = 'settings-divider';

  // --- Section 4: Monitor & Alert Thresholds ---
  let monitorState: ResolvedMonitorPrefs = resolveMonitorPrefs(options.initialPreferences);
  const monitorSection = doc.createElement('div');
  monitorSection.className = 'settings-section settings-monitor-section';

  const monitorHead = doc.createElement('div');
  monitorHead.className = 'settings-monitor-head';
  const monitorTitle = doc.createElement('span');
  monitorTitle.className = 'settings-row-title';
  const monitorResetBtn = doc.createElement('button');
  monitorResetBtn.type = 'button';
  monitorResetBtn.className = 'settings-account-btn';
  monitorHead.append(monitorTitle, monitorResetBtn);

  const monitorGrid = doc.createElement('div');
  monitorGrid.className = 'settings-monitor-grid';

  const makeNumberField = (id: string, min: number, max: number) => {
    const row = doc.createElement('label');
    row.className = 'settings-monitor-field';
    const labelEl = doc.createElement('span');
    const inputEl = doc.createElement('input');
    inputEl.id = id;
    inputEl.type = 'number';
    inputEl.min = String(min);
    inputEl.max = String(max);
    inputEl.step = '1';
    inputEl.className = 'settings-monitor-input';
    row.append(labelEl, inputEl);
    return { row, labelEl, inputEl };
  };

  const cacheScopeRow = doc.createElement('div');
  cacheScopeRow.className = 'settings-monitor-field';
  const cacheScopeLabel = doc.createElement('span');
  const cacheScopeGroup = doc.createElement('div');
  cacheScopeGroup.className = 'lang-seg';
  cacheScopeGroup.setAttribute('role', 'group');
  const btnScopeSession = doc.createElement('button');
  btnScopeSession.id = 'monitor-cache-scope-session';
  btnScopeSession.type = 'button';
  btnScopeSession.className = 'lang-pill';
  const btnScopeTurn = doc.createElement('button');
  btnScopeTurn.id = 'monitor-cache-scope-turn';
  btnScopeTurn.type = 'button';
  btnScopeTurn.className = 'lang-pill';
  cacheScopeGroup.append(btnScopeSession, btnScopeTurn);
  cacheScopeRow.append(cacheScopeLabel, cacheScopeGroup);

  const waitSecField = makeNumberField('monitor-wait-sec', 0, 999);

  let inlineBarState: ResolvedInlineBarPrefs = resolveInlineBarPrefs(options.initialPreferences);
  const inlineBarRow = doc.createElement('div');
  inlineBarRow.className = 'settings-monitor-field settings-inline-row';
  const inlineBarLabel = doc.createElement('span');
  const inlinePillsWrap = doc.createElement('div');
  inlinePillsWrap.className = 'settings-inline-pills';
  inlinePillsWrap.setAttribute('role', 'group');

  const inlinePillButtons = new Map<InlineBarPreferenceKey, HTMLButtonElement>();
  const syncInlineBarInputs = (): void => {
    for (const [key, btn] of inlinePillButtons.entries()) {
      setAttr(btn, 'aria-pressed', String(inlineBarState[key]));
    }
  };

  for (const key of INLINE_BAR_PREFERENCE_KEYS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'settings-inline-pill';
    btn.dataset.prefKey = key;
    btn.addEventListener('click', () => {
      const next = !inlineBarState[key];
      inlineBarState = { ...inlineBarState, [key]: next };
      syncInlineBarInputs();
      void onMonitorPrefsChange?.({ [key]: next });
    });
    inlinePillButtons.set(key, btn);
    inlinePillsWrap.append(btn);
  }
  inlineBarRow.append(inlineBarLabel, inlinePillsWrap);

  const syncMonitorInputs = (): void => {
    setAttr(btnScopeSession, 'aria-pressed', String(monitorState.cacheChipScope === 'session'));
    setAttr(btnScopeTurn, 'aria-pressed', String(monitorState.cacheChipScope === 'turn'));
    waitSecField.inputEl.value = String(monitorState.firstTokenWaitSeconds);
    syncInlineBarInputs();
  };

  const commitMonitorChange = (patch: Partial<ResolvedMonitorPrefs>): void => {
    monitorState = resolveMonitorPrefs({ ...monitorState, ...patch });
    syncMonitorInputs();
    void onMonitorPrefsChange?.({
      cacheChipScope: monitorState.cacheChipScope,
      firstTokenWaitSeconds: monitorState.firstTokenWaitSeconds,
    });
  };

  const readIntInput = (input: HTMLInputElement, fallback: number): number => {
    const n = Number.parseInt(input.value, 10);
    return Number.isFinite(n) ? n : fallback;
  };

  btnScopeSession.addEventListener('click', () => {
    if (monitorState.cacheChipScope !== 'session') commitMonitorChange({ cacheChipScope: 'session' });
  });
  btnScopeTurn.addEventListener('click', () => {
    if (monitorState.cacheChipScope !== 'turn') commitMonitorChange({ cacheChipScope: 'turn' });
  });
  waitSecField.inputEl.addEventListener('change', () => {
    commitMonitorChange({ firstTokenWaitSeconds: readIntInput(waitSecField.inputEl, monitorState.firstTokenWaitSeconds) });
  });
  monitorResetBtn.addEventListener('click', () => {
    monitorState = resolveMonitorPrefs(DEFAULT_MONITOR_PREFS);
    inlineBarState = { ...DEFAULT_INLINE_BAR_PREFS };
    syncMonitorInputs();
    void onMonitorPrefsChange?.({
      cacheChipScope: monitorState.cacheChipScope,
      firstTokenWaitSeconds: monitorState.firstTokenWaitSeconds,
      ...DEFAULT_INLINE_BAR_PREFS,
    });
  });

  monitorGrid.append(cacheScopeRow, waitSecField.row, inlineBarRow);
  monitorSection.append(monitorHead, monitorGrid);

  popover.append(debugSection, div1, accountSection, divAccount, langSection, div2, fontSection, div3, monitorSection);
  mountRoot.append(popover);

  const isOpen = (): boolean => popover.matches(':popover-open') || popover.dataset.open === 'true';
  const supportsAnchor = (): boolean =>
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area', 'block-end');
  let resizeRaf: number | null = null;
  let lastSyncedFontSig: string | null = null;

  const positionPopover = (): void => {
    if (supportsAnchor()) return;
    const r = trigger.getBoundingClientRect();
    const vw = doc.documentElement.clientWidth || window.innerWidth;
    const vh = doc.documentElement.clientHeight || window.innerHeight;
    const top = Math.max(8, r.bottom + 6);
    const availableHeight = Math.max(120, vh - top - 8);
    popover.style.maxHeight = `${Math.round(availableHeight)}px`;
    const popRect = popover.getBoundingClientRect();
    const popW = popRect.width || 276;
    const left = Math.max(8, Math.min(vw - popW - 8, r.right - popW));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  };

  const renderDebugStatus = (): void => {
    setAttr(debugToggle, 'aria-checked', String(debugState.enabled));
    debugToggle.disabled = Boolean(debugState.busy);
    debugToggle.title = t('debugLaunchTitle');
    setAttr(debugToggle, 'aria-label', t('debugLaunchTitle'));

    let tone = 'off';
    let msg = t('debugLaunchStatusOff');
    if (debugState.busy) {
      tone = 'saving';
      msg = t('debugLaunchSaving');
    } else if (debugState.error) {
      tone = 'error';
      msg = t('debugLaunchFailed');
    } else if (!debugState.enabled) {
      if (debugState.activePortPresent) {
        tone = 'ready';
        msg = t('debugLaunchStatusExternal');
      } else {
        tone = 'off';
        msg = t('debugLaunchStatusOff');
      }
    } else if (debugState.activePortPresent) {
      tone = 'ready';
      msg = t('debugLaunchStatusReady');
    } else if (debugState.platform === 'darwin') {
      tone = 'restart';
      msg = t('debugLaunchStatusRestartMac');
    } else {
      tone = 'restart';
      msg = t('debugLaunchStatusRestart');
    }

    debugStatusEl.dataset.tone = tone;
    setText(debugStatusEl, msg);
  };

  const renderRecordingAccount = (): void => {
    accountSelect.disabled = Boolean(accountState.busy);
    accountAddToggle.disabled = Boolean(accountState.busy);
    accountSaveBtn.disabled = Boolean(accountState.busy);
    accountCancelBtn.disabled = Boolean(accountState.busy);
    accountInput.disabled = Boolean(accountState.busy);

    const realAccounts = (accountState.accounts || []).filter((a) => a && a.id && a.id !== 'all');
    const selectedKey = accountState.selected || 'auto';
    const sig = `${language.language}|${selectedKey}|${realAccounts
      .map((a) => `${a.id}:${a.email || a.name}:${Boolean(a.primary)}`)
      .join(',')}`;
    if (accountSelect.dataset.sig !== sig) {
      accountSelect.dataset.sig = sig;
      const autoOpt = doc.createElement('option');
      autoOpt.value = 'auto';
      autoOpt.textContent = t('recordingAccountAuto');
      autoOpt.selected = selectedKey === 'auto';
      const opts = [autoOpt];
      for (const acc of realAccounts) {
        const opt = doc.createElement('option');
        opt.value = acc.id;
        const label = acc.email || acc.name || `Account (${acc.id.slice(0, 8)})`;
        const primarySuffix = acc.primary
          ? language.language === 'zh-CN'
            ? ' (主)'
            : ' (Primary)'
          : '';
        opt.textContent = `${label}${primarySuffix}`;
        opt.selected = acc.id === selectedKey;
        opts.push(opt);
      }
      accountSelect.replaceChildren(...opts);
    } else if (accountSelect.value !== selectedKey) {
      accountSelect.value = selectedKey;
    }

    const activeId = accountState.active || accountState.selected || null;
    const matched = activeId ? realAccounts.find((a) => a.id === activeId) : null;
    const activeLabel =
      matched?.email ||
      matched?.name ||
      (activeId ? `Account (${activeId.slice(0, 8)})` : '—');

    let tone = 'ready';
    let msg = accountState.selected
      ? t('recordingAccountStatusPinned', { account: activeLabel })
      : t('recordingAccountStatusAuto', { account: activeLabel });
    if (accountState.busy) {
      tone = 'saving';
      msg = t('debugLaunchSaving');
    } else if (accountState.error) {
      tone = 'error';
      msg = accountState.error;
    } else if (accountState.notice) {
      tone = 'ready';
      msg = accountState.notice;
    }
    accountStatusEl.dataset.tone = tone;
    setText(accountStatusEl, msg);
  };

  const syncLanguage = (lang: LanguageCode = language.language, saveError = languageSaveError): void => {
    languageSaveError = saveError;
    const isZh = lang === 'zh-CN';
    setAttr(btnZh, 'aria-pressed', String(isZh));
    setAttr(btnEn, 'aria-pressed', String(!isZh));
    btnZh.classList.toggle('is-active', isZh);
    btnEn.classList.toggle('is-active', !isZh);
    setHidden(langErrorEl, !saveError);
    if (saveError) setText(langErrorEl, t('languageSaveFailed'));
  };

  const localize = (): void => {
    const title = t('settingsButton');
    setAttr(popover, 'aria-label', title);
    trigger.title = title;
    setAttr(trigger, 'aria-label', title);
    setText(debugTitle, t('debugLaunchTitle'));
    setText(debugDesc, t('debugLaunchDesc'));
    setText(accountTitle, t('recordingAccountTitle'));
    setText(accountDesc, t('recordingAccountDesc'));
    setAttr(accountSelect, 'aria-label', t('recordingAccountTitle'));
    setText(accountAddToggle, t('recordingAccountAddBtn'));
    accountInput.placeholder = t('recordingAccountInputPlaceholder');
    setAttr(accountInput, 'aria-label', t('recordingAccountInputPlaceholder'));
    setText(accountSaveBtn, t('recordingAccountSaveBtn'));
    setText(accountCancelBtn, t('recordingAccountCancelBtn'));
    setText(langTitle, t('languageSection'));
    setAttr(langGroup, 'aria-label', t('languageSection'));
    setText(btnZh, t('languageZhLabel'));
    setText(btnEn, t('languageEnLabel'));
    setText(tokenUnitTitle, t('tokenUnitSection'));
    setAttr(tokenUnitGroup, 'aria-label', t('tokenUnitSection'));
    setText(unitButtons[0].el, t('tokenUnitInternational'));
    setText(unitButtons[1].el, t('tokenUnitChinese'));
    setText(unitButtons[2].el, t('tokenUnitAuto'));
    syncTokenUnit();
    syncLanguage(language.language, languageSaveError);
    renderDebugStatus();
    renderRecordingAccount();
    fontControls.localize();
    setText(monitorTitle, t('settingsMonitorTitle'));
    setText(monitorResetBtn, t('settingsMonitorReset'));
    setText(cacheScopeLabel, t('settingsCacheScope'));
    setAttr(cacheScopeGroup, 'aria-label', t('settingsCacheScope'));
    setText(btnScopeSession, t('settingsCacheScopeSession'));
    setText(btnScopeTurn, t('settingsCacheScopeTurn'));
    setText(waitSecField.labelEl, t('settingsWaitAlert'));
    setText(inlineBarLabel, t('inlineBarSection'));
    setAttr(inlinePillsWrap, 'aria-label', t('inlineBarSection'));
    for (const [key, btn] of inlinePillButtons.entries()) {
      setText(btn, t(key));
    }
    syncMonitorInputs();
  };

  const syncPreferences = (prefs?: Partial<PreferencesSnapshot> | null): void => {
    if (!prefs || typeof prefs !== 'object' || 'error' in prefs) return;
    const p = prefs as Partial<{
      usageFontScale: unknown;
      sidebarFontScale: unknown;
      inlineFontScale: unknown;
      debugLaunchEnabled: unknown;
    }>;
    const fontSig = `${p.usageFontScale ?? ''}|${p.sidebarFontScale ?? ''}|${p.inlineFontScale ?? ''}`;
    if (fontSig !== lastSyncedFontSig) {
      lastSyncedFontSig = fontSig;
      fontControls.sync(prefs);
    }
    if ('debugLaunchEnabled' in prefs && typeof prefs.debugLaunchEnabled === 'boolean' && !debugState.busy) {
      if (debugState.enabled !== prefs.debugLaunchEnabled) {
        debugState.enabled = prefs.debugLaunchEnabled;
        renderDebugStatus();
      }
    }
    const nextTokenUnit = resolveTokenUnit(
      'tokenUnit' in prefs ? (prefs as { tokenUnit?: unknown }).tokenUnit : undefined,
    );
    if (nextTokenUnit !== tokenUnitState) {
      tokenUnitState = nextTokenUnit;
      syncTokenUnit();
    }
    const nextMonitor = resolveMonitorPrefs(prefs);
    const nextInline = resolveInlineBarPrefs(prefs);
    const inlineChanged = INLINE_BAR_PREFERENCE_KEYS.some((k) => nextInline[k] !== inlineBarState[k]);
    if (
      nextMonitor.cacheChipScope !== monitorState.cacheChipScope ||
      nextMonitor.firstTokenWaitSeconds !== monitorState.firstTokenWaitSeconds ||
      inlineChanged
    ) {
      monitorState = nextMonitor;
      inlineBarState = nextInline;
      syncMonitorInputs();
    }
  };

  const syncDebugLaunch = (next: Partial<DebugLaunchUiState>): void => {
    let changed = false;
    for (const key of Object.keys(next) as Array<keyof DebugLaunchUiState>) {
      const value = next[key];
      if (!Object.is(debugState[key], value)) {
        (debugState as unknown as Record<string, unknown>)[key] = value;
        changed = true;
      }
    }
    if (changed) renderDebugStatus();
  };

  const syncRecordingAccount = (next: Partial<RecordingAccountUiState>): void => {
    for (const key of Object.keys(next) as Array<keyof RecordingAccountUiState>) {
      (accountState as unknown as Record<string, unknown>)[key] = next[key];
    }
    renderRecordingAccount();
  };

  const cancelResizeRaf = (): void => {
    if (resizeRaf !== null) {
      cancelAnimationFrame(resizeRaf);
      resizeRaf = null;
    }
  };

  const close = (): void => {
    cancelResizeRaf();
    if (!isOpen()) return;
    delete popover.dataset.open;
    try {
      popover.hidePopover();
    } catch {
      popover.style.display = 'none';
    }
    setAttr(trigger, 'aria-expanded', 'false');
  };

  const open = (): void => {
    localize();
    fontControls.syncInputs();
    try {
      popover.showPopover();
    } catch {
      popover.dataset.open = 'true';
      popover.style.display = 'block';
    }
    positionPopover();
    setAttr(trigger, 'aria-expanded', 'true');
    void onRefreshDebugLaunch?.();
  };

  const onTriggerClick = (e: Event): void => {
    e.stopPropagation();
    if (isOpen()) close();
    else open();
  };

  const onDocPointerDown = (e: Event): void => {
    if (!isOpen()) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    if (path.includes(popover) || path.includes(trigger)) return;
    close();
  };

  const onDocKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && isOpen()) {
      e.stopPropagation();
      close();
      trigger.focus();
    }
  };

  const onViewportChange = (): void => {
    if (!isOpen() || supportsAnchor() || resizeRaf !== null) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = null;
      if (isOpen()) positionPopover();
    });
  };

  setAttr(trigger, 'aria-haspopup', 'dialog');
  setAttr(trigger, 'aria-expanded', 'false');
  setAttr(trigger, 'aria-controls', popover.id);
  trigger.addEventListener('click', onTriggerClick);
  doc.addEventListener('pointerdown', onDocPointerDown, true);
  doc.addEventListener('keydown', onDocKeyDown, true);
  window.addEventListener('resize', onViewportChange, { passive: true });

  localize();
  syncPreferences(options.initialPreferences);

  return {
    element: popover,
    syncPreferences,
    syncDebugLaunch,
    syncRecordingAccount,
    syncLanguage,
    localize,
    close,
    dispose: () => {
      close();
      trigger.removeEventListener('click', onTriggerClick);
      doc.removeEventListener('pointerdown', onDocPointerDown, true);
      doc.removeEventListener('keydown', onDocKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      popover.remove();
    },
  };
}
