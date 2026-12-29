// ── 输出精简面（「精简」能力层）──────────────────────────────────────────────
//
// 只经 outputCompactor RPC 命名空间读写宿主状态，不耦合 MCP / ToolSearch / Skills。
// 展示模式、节省、趋势、来源与原文回读。内部规则、评估器与估算器
// 仍由宿主提供并自动工作，不在界面上出现。
// 常量表只存中文原文，渲染点过 t()（满足 test/client-i18n.test.mjs）。

const COMPACTOR_MODE_OPTIONS = [
  {
    id: 'off',
    label: '关闭',
    description: '保持原始输出',
    about: '不处理工具输出，也不改写任何内容。',
  },
  {
    id: 'shadow',
    label: '只观察',
    description: '看看能省多少',
    about: '不改模型看到的输出，只记录预计能节省多少。',
  },
  {
    id: 'active',
    label: '开启精简',
    description: '自动精简并保留原文',
    about: '自动精简已支持的输出；需要时可按范围回读原文。',
  },
];

function formatCompactorBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1) + ' KB';
  return String(Math.round(bytes)) + ' B';
}

function compactorNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatCompactorTokens(tokens) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens < 0) return '—';
  if (tokens >= 1000000) return (tokens / 1000000).toFixed(tokens >= 10000000 ? 0 : 1) + 'M';
  if (tokens >= 1000) return (tokens / 1000).toFixed(tokens >= 100000 ? 0 : 1) + 'K';
  return String(Math.round(tokens));
}

function formatCompactorShortDate(isoDate) {
  if (typeof isoDate !== 'string') return '';
  const parts = isoDate.split('-');
  return parts.length === 3 ? parts[1] + '-' + parts[2] : isoDate;
}

function compactorSavingsRate(rawBytes, savedBytes) {
  if (typeof rawBytes !== 'number' || rawBytes <= 0 || typeof savedBytes !== 'number' || savedBytes < 0) return null;
  const pct = Math.min(100, Math.round((savedBytes / rawBytes) * 100));
  return pct + '%';
}

// Explicit projection for downloads. The full stats response can contain
// local directories, estimator names and diagnostic messages.
function compactorDownloads(series, period, shadow) {
  const mode = shadow ? 'shadow' : 'active';
  const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const rows = series.map(day => ({
    mode, period,
    start_date: validDate(day.date) ? day.date : null,
    end_date: validDate(day.endDate ?? day.date) ? (day.endDate ?? day.date) : null,
    calls: compactorNumber(shadow ? day.shadowCalls : day.activeCalls),
    matches: compactorNumber(shadow ? day.shadowMatches : day.replaced),
    raw_bytes: compactorNumber(shadow ? day.shadowRawBytes : day.rawBytes),
    after_bytes: compactorNumber(shadow ? day.shadowAfterBytes : day.afterBytes),
    saved_bytes: compactorNumber(shadow ? day.shadowSavedBytes : day.savedBytes),
    estimated_saved_tokens: compactorNumber(shadow ? day.shadowSavedTokens : day.savedTokens),
    ...(!shadow ? {
      recalls: compactorNumber(day.recallCalls),
      recall_request_bytes: compactorNumber(day.recallRequestBytes),
      recall_response_bytes: compactorNumber(day.recallBytes),
      net_saved_bytes: compactorNumber(day.netSavedBytes),
    } : {}),
  }));
  if (!rows.length) return null;
  const file = 'dsh-slim-' + mode + '-' + period + '-' + (rows[rows.length - 1].end_date ?? 'summary');
  const csv = [Object.keys(rows[0]).join(','), ...rows.map(row => Object.values(row).join(','))].join('\r\n') + '\r\n';
  const link = (label, type, content) => h('a', {
    className: 'dsh-mcp-btn sm',
    href: 'data:' + type + ';charset=utf-8,' + encodeURIComponent(content),
    download: file + '.' + label.toLowerCase(),
    'aria-label': t('导出趋势') + ' ' + label,
  }, label);
  return h('div', { className: 'dsh-mcp-compactor-downloads' },
    h('span', { className: 'dsh-mcp-compactor-note' }, t('导出趋势')),
    link('CSV', 'text/csv', csv),
    link('JSON', 'application/json', JSON.stringify(rows, null, 2)),
  );
}

function compactorInsights(insights, shadow) {
  const labels = {
    protected: t('保留文件内容或指定格式'),
    unmatched: t('未识别命令或输出格式'),
    incomplete: t('执行异常、截断或非文本'),
    compatibility: t('当前宿主或平台尚未验证'),
    small: t('输出很短或精简收益不足'),
    recovery: t('原文暂存或回读不可用'),
    other: t('其他原因'),
  };
  const entries = (group) => Object.entries(group ?? {}).filter(([, row]) => row?.count > 0)
    .sort((a, b) => (b[1].bytes ?? -1) - (a[1].bytes ?? -1) || b[1].count - a[1].count);
  const commands = entries(insights?.commands);
  const kept = entries(insights?.kept);
  if (!commands.length && !kept.length) return null;
  const section = (title, rows, label) => {
    if (!rows.length) return null;
    const peak = rows[0][1].bytes;
    return h('section', { className: 'dsh-mcp-compactor-breakdown', 'aria-label': title },
      h('div', { className: 'dsh-mcp-compactor-chart-title' }, title),
      rows.map(([name, row]) => h('div', { key: name, className: 'dsh-mcp-compactor-line' },
        h('span', null, label(name)),
        h('span', { className: 'dsh-mcp-compactor-note' }, t('{count} 次', { count: row.count })),
        h('strong', null, formatCompactorBytes(row.bytes)),
        peak > 0 && row.bytes > 0 ? h('i', { 'aria-hidden': true, style: { width: (100 * row.bytes / peak) + '%' } }) : null,
      )),
    );
  };
  return h('details', { className: 'dsh-mcp-compactor-insights' },
    h('summary', null, t('查看节省来源与保留原文的原因')),
    h('div', { className: 'dsh-mcp-compactor-note' }, t('按保留的本机记录汇总，不含回读开销。原样返回的字节不计入节省。')),
    section(shadow ? t('各命令预计减少') : t('各命令实际减少'), commands, name => name === 'other' ? t('其他命令') : name),
    section(t('原样返回的输出'), kept, name => labels[name] ?? labels.other),
  );
}

// ADR 0032. An explicit, read-only match check. Do not send input as the user
// types, render raw RPC errors or retain the command when the disclosure closes.
const CompactorCommandCheck = ({ call, platform }) => {
  const [tool, setTool] = useState(platform === 'win32' ? 'pwsh' : 'bash');
  const [command, setCommand] = useState('');
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    setBusy(false);
    setAnswer(null);
    setCommand('');
    return () => { revision.current += 1; };
  }, [call]);
  const reset = () => {
    revision.current += 1;
    setBusy(false);
    setAnswer(null);
  };
  const invalid = /[\0\r\n]/.test(command) || command.length > 4096;
  const disabled = busy || invalid || !command.trim() || typeof call !== 'function';
  const check = async () => {
    if (disabled) return;
    const request = ++revision.current;
    setBusy(true);
    setAnswer(null);
    try {
      const result = await call('explainCommand', { tool, command });
      if (request === revision.current) setAnswer(result?.ok ? result : { state: 'failed' });
    } catch {
      if (request === revision.current) setAnswer({ state: 'failed' });
    } finally {
      if (request === revision.current) setBusy(false);
    }
  };
  const resultText = () => {
    if (invalid || answer?.state === 'invalid') return t('一次输入一行命令，最多 4096 个字符。');
    if (!answer) return null;
    if (answer.state === 'unverified') return t('已识别此命令。当前宿主或平台尚未验证，会保留原文。');
    if (answer.state === 'protected') return t('文件读取、指定格式或命令选项受保护，会保留原文。');
    if (answer.state === 'unmatched') return t('无法安全识别命令或管道，会保留原文。');
    const categories = {
      navigation: t('文件清单与搜索结果'),
      test: t('测试结果'),
      git: t('Git 输出'),
      diagnostics: t('诊断信息'),
      build: t('构建与安装报告'),
      cloud: t('容器与云服务输出'),
      data: t('结构化数据'),
      generic: t('重复行或片段'),
    };
    if (!['generic', 'candidate'].includes(answer.state) || !Object.hasOwn(categories, answer.category)) {
      return t('暂时无法检查，请刷新后重试。');
    }
    return h('div', null,
      h('strong', null, answer.state === 'generic'
        ? t('仅尝试通用 JSON 或终端格式精简。')
        : t('已匹配「{category}」。', { category: categories[answer.category] })),
      ' ', t('开启精简后，只有输出完整且确实能节省空间时才会替换。'),
      answer.mayRequireRecall ? ' ' + t('部分结果需要原文暂存和回读可用。') : null,
    );
  };
  return h('details', {
    className: 'dsh-mcp-compactor-insights',
    onToggle: e => { if (!e.currentTarget.open) { reset(); setCommand(''); } },
  },
    h('summary', null, t('检查一条命令')),
    h('div', { className: 'dsh-mcp-compactor-note' },
      t('检查时，命令会发送到当前 DSH 宿主。工具箱不会执行或保存命令，请先移除密钥。')),
    h('div', { className: 'dsh-mcp-compactor-check' },
      h(Select, {
        value: tool, 'aria-label': t('命令环境'),
        options: [{ value: 'bash', label: 'Bash' }, { value: 'pwsh', label: 'PowerShell' }],
        onChange: e => { reset(); setTool(e.target.value); },
      }),
      h('textarea', {
        rows: 1, spellCheck: false, autoComplete: 'off', autoCapitalize: 'none',
        'aria-label': t('待检查的命令'), 'aria-invalid': invalid,
        placeholder: 'git diff --stat', value: command,
        onChange: e => { reset(); setCommand(e.target.value); },
        onKeyDown: e => {
          if (e.key !== 'Enter' || e.nativeEvent?.isComposing || e.shiftKey) return;
          e.preventDefault();
          void check();
        },
      }),
      h(Btn, { cls: 'sm', disabled, onClick: check, children: busy ? t('检查中…') : t('检查') }),
    ),
    h('div', { className: 'dsh-mcp-compactor-note', role: 'status', 'aria-live': 'polite' }, resultText()),
  );
};

function compactorSettingsSnapshot(value) {
  const recall = value?.recall;
  if (!value || !recall
    || typeof recall.enabled !== 'boolean'
    || !Number.isFinite(recall.ttlHours)
    || !Number.isFinite(recall.maxTotalBytes)
    || !Number.isFinite(recall.maxEntryBytes)) return null;
  return {
    mode: value.mode,
    recall: {
      enabled: recall.enabled,
      ttlHours: recall.ttlHours,
      maxTotalBytes: recall.maxTotalBytes,
      maxEntryBytes: recall.maxEntryBytes,
    },
  };
}

function useCompactorState({ call, flash }) {
  const [status, setStatus] = useState(null);
  const [settings, setSettings] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState('');
  const mountedRef = useRef(true);
  const readSequence = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      readSequence.current += 1;
    };
  }, []);

  const load = useCallback(async (notify = false) => {
    const sequence = ++readSequence.current;
    if (typeof call !== 'function') {
      if (!mountedRef.current || sequence !== readSequence.current) return;
      setLoading(false);
      setError(t('输出精简服务未连接'));
      return;
    }
    setLoading(true);
    try {
      const [statusRes, settingsRes, statsRes] = await Promise.all([
        call('status'),
        call('settings'),
        call('stats'),
      ]);
      if (!mountedRef.current || sequence !== readSequence.current) return;
      if (!statusRes?.ok) throw new Error(statusRes?.error || t('读取输出精简状态失败'));
      if (!settingsRes?.ok) throw new Error(settingsRes?.error || t('读取输出精简配置失败'));
      if (!statsRes?.ok) throw new Error(statsRes?.error || t('读取输出精简统计失败'));
      setStatus(statusRes);
      setSettings(settingsRes.settings || null);
      setStats(statsRes);
      setError('');
      if (notify && flash) flash(t('已刷新输出精简状态'));
    } catch (err) {
      if (!mountedRef.current || sequence !== readSequence.current) return;
      setError(String(err?.message || err));
    } finally {
      if (mountedRef.current && sequence === readSequence.current) setLoading(false);
    }
  }, [call, flash]);

  useEffect(() => { load(false); }, [load]);

  const applySnapshotResponse = useCallback((res) => {
    if (res?.settings) setSettings(res.settings);
    setStatus((prev) => {
      if (!prev) return prev;
      const live = res?.liveSettings;
      const nextMode = live?.mode ?? res?.settings?.mode ?? prev.mode;
      return {
        ...prev,
        mode: nextMode,
        recall: live?.recall ?? res?.settings?.recall ?? prev.recall,
        effectiveSettings: res?.effectiveSettings ?? res?.settings ?? prev.effectiveSettings,
        liveSettings: live ?? prev.liveSettings,
        runtimeMismatch: typeof res?.runtimeMismatch === 'boolean' ? res.runtimeMismatch : prev.runtimeMismatch,
        recallToolRegistered: typeof res?.recallToolRegistered === 'boolean'
          ? res.recallToolRegistered
          : prev.recallToolRegistered,
      };
    });
  }, []);

  const applySettings = useCallback(async (patch, successMessage) => {
    if (typeof call !== 'function') return null;
    const expectedSettings = compactorSettingsSnapshot(settings);
    if (!expectedSettings) {
      const message = t('无法确认当前设置快照，请刷新后重试');
      setError(message);
      if (flash) flash(message, 'err');
      return null;
    }
    setSaving(true);
    setError('');
    try {
      const res = await call('updateSettings', { settings: patch, expectedSettings });
      if (!mountedRef.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('保存输出精简配置失败'));
      applySnapshotResponse(res);
      const diag = Array.isArray(res.diagnostics) && res.diagnostics.length > 0 ? res.diagnostics[0] : '';
      if (flash) flash(diag ? t('{message} · 提示：{detail}', { message: successMessage, detail: diag }) : successMessage, diag ? 'warn' : 'ok');
      return res;
    } catch (err) {
      const raw = String(err?.message || err);
      const conflictMessage = raw === '输出精简设置已在其他窗口更新，请刷新后同步或切换'
        ? t('输出精简设置已在其他窗口更新，请刷新后同步或切换')
        : '';
      const conflict = conflictMessage !== '';
      if (conflict) await load(false);
      if (!mountedRef.current) return null;
      const msg = conflict ? conflictMessage : raw;
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [call, flash, load, applySnapshotResponse, settings]);

  const setMode = useCallback((nextMode) => {
    if (!nextMode) return;
    const savedMode = settings?.mode ?? status?.effectiveSettings?.mode ?? status?.mode ?? 'off';
    const liveMode = status?.liveSettings?.mode ?? status?.mode ?? settings?.mode ?? 'off';
    if (nextMode === savedMode && nextMode === liveMode) return;
    const option = COMPACTOR_MODE_OPTIONS.find((item) => item.id === nextMode);
    applySettings({ mode: nextMode }, t('已切换为「{mode}」', { mode: t(option ? option.label : nextMode) }));
  }, [settings, status, applySettings]);

  const syncLiveSettings = useCallback(async () => {
    if (typeof call !== 'function') return null;
    setSaving(true);
    setError('');
    try {
      const res = await call('syncLive');
      if (!mountedRef.current) return null;
      if (!res?.ok) throw new Error(res?.error || t('同步已保存设置失败'));
      applySnapshotResponse(res);
      if (res.runtimeMismatch === true) throw new Error(t('同步已保存设置失败'));
      if (flash) flash(t('已同步运行设置'));
      return res;
    } catch (err) {
      if (!mountedRef.current) return null;
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
      return null;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [call, flash, applySnapshotResponse]);

  const clearSidecar = useCallback(async () => {
    if (typeof call !== 'function') return;
    setClearing(true);
    setError('');
    try {
      const res = await call('clearSidecar');
      if (!mountedRef.current) return;
      if (!res?.ok) throw new Error(res?.error || t('清理原文缓存失败'));
      if (res.sidecar) {
        setStatus((prev) => (prev ? {
          ...prev,
          sidecar: res.sidecar,
          ...(typeof res.recallToolRegistered === 'boolean'
            ? { recallToolRegistered: res.recallToolRegistered }
            : {}),
        } : prev));
        setStats((prev) => (prev ? { ...prev, sidecar: res.sidecar } : prev));
      }
      if (flash) flash(t('已清理 {count} 条原文缓存', { count: res.removed ?? 0 }));
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = String(err?.message || err);
      setError(msg);
      if (flash) flash(msg, 'err');
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  }, [call, flash]);

  return {
    status,
    settings,
    stats,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    syncLiveSettings,
    clearSidecar,
  };
}

const CompactorFace = ({ call, flash }) => {
  const {
    status,
    settings,
    stats,
    loading,
    saving,
    clearing,
    error,
    load,
    setMode,
    syncLiveSettings,
    clearSidecar,
  } = useCompactorState({ call, flash });

  const liveSettings = status?.liveSettings ?? null;
  const savedSettingsView = settings ?? status?.effectiveSettings ?? null;
  const activeMode = liveSettings?.mode ?? status?.mode ?? settings?.mode ?? 'off';
  const savedMode = settings?.mode ?? status?.effectiveSettings?.mode ?? activeMode;
  const settingsSignature = (value) => value && typeof value === 'object'
    ? JSON.stringify({
      mode: value.mode ?? null,
      recall: value.recall ?? null,
    })
    : '';
  const runtimeMismatch = status?.runtimeMismatch === true
    || (liveSettings !== null && savedSettingsView !== null
      && settingsSignature(liveSettings) !== settingsSignature(savedSettingsView));
  const compactorModeLabel = (mode) => t(
    (COMPACTOR_MODE_OPTIONS.find((option) => option.id === mode) || { label: mode }).label,
  );
  const sidecar = stats?.sidecar ?? status?.sidecar ?? { count: 0, totalBytes: 0, directory: '' };
  const wasm = status?.wasm ?? null;
  const shadowView = activeMode === 'shadow';

  const statsData = stats ?? {};
  const displayMode = shadowView ? 'shadow' : 'active';
  const totalCalls = statsData.byMode
    ? compactorNumber(statsData.byMode[displayMode]?.calls)
    : compactorNumber(statsData.totalCalls);
  const replaced = compactorNumber(statsData.replaced);
  const shadowMatches = compactorNumber(statsData.shadowMatches);
  const recalled = compactorNumber(statsData.recalled);
  const rawBytes = compactorNumber(statsData.rawBytes);
  const savedBytes = compactorNumber(statsData.savedBytes);
  const shadowRawBytes = compactorNumber(statsData.shadowRawBytes);
  const shadowSavedBytes = compactorNumber(statsData.shadowSavedBytes);
  const shadowSavedTokens = compactorNumber(statsData.shadowSavedTokens);
  const recallBytes = compactorNumber(statsData.recallBytes);
  const recallRequestBytes = compactorNumber(statsData.recallRequestBytes);
  const recallCostBytes = recallBytes !== null && recallRequestBytes !== null
    ? recallBytes + recallRequestBytes
    : (recallBytes !== null ? recallBytes : null);
  const netSavedBytes = compactorNumber(statsData.netSavedBytes);
  const savedTokens = compactorNumber(statsData.savedTokens);
  const savingsPct = compactorSavingsRate(rawBytes, savedBytes);
  const shadowSavingsPct = compactorSavingsRate(shadowRawBytes, shadowSavedBytes);
  const auditErrors = (Number(statsData.auditReadErrors) || 0) + (Number(statsData.auditWriteErrors) || 0);

  const [selectedPeriod, setSelectedPeriod] = useState('daily');
  const renderTrends = () => {
    const intervals = [
      ['daily', t('按天')], ['weekly', t('按周')], ['monthly', t('按月')],
    ].filter(([key]) => Array.isArray(statsData[key]) && statsData[key].length);
    const period = intervals.some(([id]) => id === selectedPeriod) ? selectedPeriod : 'daily';
    const series = statsData[period] ?? [];
    const valueOf = point => compactorNumber(shadowView ? point.shadowSavedTokens : point.savedTokens);
    const sampled = point => point.observed !== false && (
      (shadowView ? point.shadowCalls : point.activeCalls) > 0
      || valueOf(point) > 0
      || (shadowView ? point.metrics?.shadowEstimators : point.metrics?.activeEstimators)?.length > 0
    );
    if (!intervals.some(([id]) => statsData[id].some(sampled))) {
      return h('div', { className: 'dsh-mcp-compactor-note' }, t('还没有可显示的每日趋势'));
    }
    const controls = intervals.length > 1 ? h('div', { className: 'dsh-mcp-compactor-periods', role: 'group', 'aria-label': t('趋势周期') },
      intervals.map(([id, label]) => h('button', {
        key: id, type: 'button', 'aria-pressed': period === id, onClick: () => setSelectedPeriod(id),
      }, label)),
    ) : null;
    const empty = !series.some(sampled);
    const actions = h('div', { className: 'dsh-mcp-compactor-chart-head' },
      controls,
      !empty ? compactorDownloads(series, period, shadowView) : null,
    );
    if (empty) {
      return h('div', { className: 'dsh-mcp-compactor-chart' },
        h('span', { className: 'dsh-mcp-compactor-note' }, t('此时段暂无统计')), actions);
    }
    const peakValues = series.filter(sampled).map(valueOf).filter(v => v !== null);
    const peak = peakValues.length ? Math.max(...peakValues) : null;
    const last = series[series.length - 1];
    const current = formatCompactorTokens(sampled(last) ? valueOf(last) : null);
    const daily = period === 'daily';
    const weekly = period === 'weekly';
    const periodName = weekly ? t('本周') : t('本月');
    const title = daily
      ? (shadowView
        ? t('每日预计节省 Token（近 {days} 天）', { days: series.length })
        : t('每日节省 Token（近 {days} 天）', { days: series.length }))
      : weekly
        ? (shadowView ? t('近 8 周 · 每周预计节省 Token') : t('近 8 周 · 每周节省 Token'))
        : (shadowView ? t('近 6 个月 · 每月预计节省 Token') : t('近 6 个月 · 每月节省 Token'));
    const peakLabel = formatCompactorTokens(peak);
    const meta = daily
      ? (shadowView
        ? t('今日预计 {today} · 峰值 {peak}', { today: current, peak: peakLabel })
        : t('今日 {today} · 峰值 {peak}', { today: current, peak: peakLabel }))
      : t('{period} {value} · 峰值 {peak}', { period: periodName, value: current, peak: peakLabel });
    const axis = point => period === 'monthly' ? point.date.slice(0, 7) : formatCompactorShortDate(point.date);
    const tipOf = point => {
      const date = point.endDate && !daily ? point.date + ' – ' + point.endDate : point.date;
      if (!sampled(point)) return t('{date}：未采样', { date });
      const tokens = valueOf(point);
      if (tokens === null) return date + ' · ' + t('估算方式不同或记录不完整');
      if (tokens === 0) return t('{date}：0 token', { date });
      return shadowView
        ? t('{date}：预计可省 {tokens} token（命中 {shadow} 次）', {
          date, tokens: formatCompactorTokens(tokens), shadow: point.shadowMatches ?? '—',
        })
        : t('{date}：节省 {tokens} token（精简 {replaced} 次 · {bytes}）', {
          date, tokens: formatCompactorTokens(tokens), replaced: point.replaced ?? '—',
          bytes: formatCompactorBytes(point.savedBytes),
        });
    };
    return h('div', { className: 'dsh-mcp-compactor-chart' },
      h('div', { className: 'dsh-mcp-compactor-chart-head' },
        h('div', { className: 'dsh-mcp-compactor-chart-title-wrap' },
          h('span', { className: 'dsh-mcp-compactor-chart-title' }, title),
          h('span', { className: 'dsh-mcp-compactor-chart-legend' },
            h('span', { className: 'dsh-mcp-compactor-legend-item' },
              h('span', { className: 'dsh-mcp-compactor-legend-dot ' + (shadowView ? 'is-shadow' : 'is-active') }),
              shadowView ? t('预计节省') : t('实际节省'),
            ),
          ),
        ),
        h('span', { className: 'dsh-mcp-compactor-card-meta' }, meta),
      ),
      h('div', {
        className: 'dsh-mcp-compactor-chart-bars' + (peak > 0 ? '' : ' is-empty'),
        role: 'img',
        'aria-label': !daily ? title : shadowView
          ? t('近 {days} 天每日预计节省 Token 柱状图', { days: series.length })
          : t('近 {days} 天每日节省 Token 柱状图', { days: series.length }),
      },
        series.map(point => {
          const value = sampled(point) ? valueOf(point) : null;
          const heightPct = peak > 0 && value > 0 ? Math.max(8, Math.round((value / peak) * 100)) : 0;
          return h('span', {
            key: point.date,
            className: 'dsh-mcp-compactor-bar-slot',
            title: tipOf(point),
          },
            heightPct > 0
              ? h('span', {
                className: 'dsh-mcp-compactor-bar-fill' + (shadowView ? ' is-shadow' : ''),
                style: { height: heightPct + '%' },
              })
              : h('span', { className: 'dsh-mcp-compactor-bar-empty' }),
          );
        }),
      ),
      h('div', { className: 'dsh-mcp-compactor-chart-axis' },
        h('span', null, axis(series[0])),
        series.length >= 6 ? h('span', null, axis(series[Math.floor(series.length / 2)])) : null,
        h('span', null, daily ? t('今天 ({date})', { date: axis(last) }) : periodName),
      ),
      actions,
      h('span', { className: 'dsh-mcp-compactor-note' }, t('按宿主本地日期汇总，周一为每周第一天。仅统计保留的记录，缺失数据留空。')),
    );
  };

  return h('div', { className: 'dsh-mcp-compactor' },
    h('div', { className: 'dsh-mcp-compactor-head' },
      h('div', { className: 'dsh-mcp-compactor-title-wrap' },
        h('div', { className: 'dsh-mcp-compactor-title' },
          t('输出精简'),
          h(HintMarker, { text: t('在工具执行后精简输出，原始内容会保留，需要时可以按需回读。不改写命令，也不需要安装外部工具。') }),
        ),
      ),
      h('div', { className: 'dsh-mcp-compactor-head-right' },
        h(Btn, {
          cls: 'sm',
          icon: 'refresh',
          onClick: () => load(true),
          disabled: loading || saving,
          children: loading ? t('刷新中…') : t('刷新'),
        }),
      ),
    ),

    error
      ? h(Notice, {
        tone: 'err',
        icon: 'warn',
        title: t('输出精简状态不可用'),
        children: error,
        actions: [h(Btn, { key: 'retry', cls: 'sm', onClick: () => load(false), disabled: loading, children: t('重试') })],
      })
      : null,

    runtimeMismatch
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('运行状态与保存设置不一致'),
        children: activeMode !== savedMode
          ? t('当前实例仍按「{live}」执行，已保存设置为「{saved}」。请显式停用当前运行或同步已保存设置。', {
            live: compactorModeLabel(activeMode),
            saved: compactorModeLabel(savedMode),
          })
          : t('当前实例的运行设置与已保存设置不同。请显式同步已保存设置。'),
        actions: [
          activeMode !== 'off'
            ? h(Btn, {
              key: 'stop-live',
              cls: 'sm',
              disabled: saving || loading,
              onClick: () => setMode('off'),
              children: t('停用当前运行'),
            })
            : null,
          h(Btn, {
            key: 'sync-live',
            cls: 'sm',
            disabled: saving || loading,
            onClick: syncLiveSettings,
            children: t('同步已保存设置'),
          }),
        ],
      })
      : null,

    wasm?.degraded
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('暂时无法精简'),
        children: t('输出会保持原样，工具仍可正常使用。'),
      })
      : null,

    loading && !status
      ? h(Notice, {
        tone: 'info',
        icon: 'refresh',
        title: t('正在读取输出精简状态…'),
      })
      : null,

    auditErrors > 0
      ? h(Notice, {
        tone: 'warn',
        icon: 'warn',
        title: t('部分统计可能不准确'),
        children: t('有 {count} 次统计记录写入失败，保存的记录可能不完整。', { count: auditErrors }),
      })
      : null,

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('运行模式')),
        h('span', { className: 'dsh-mcp-compactor-card-meta' }, t('保存后立即生效')),
      ),
      h('div', { className: 'dsh-mcp-compactor-modes', role: 'radiogroup', 'aria-label': t('运行模式') },
        COMPACTOR_MODE_OPTIONS.map((option) => {
          const selected = activeMode === option.id;
          return h('button', {
            key: option.id,
            type: 'button',
            role: 'radio',
            'aria-checked': selected,
            title: t(option.about),
            className: 'dsh-mcp-compactor-mode' + (selected ? ' sel' : ''),
            disabled: saving || loading,
            onClick: () => setMode(option.id),
          },
            h('span', { className: 'dsh-mcp-compactor-mode-name' }, t(option.label)),
            h('span', { className: 'dsh-mcp-compactor-mode-desc' }, t(option.description)),
          );
        }),
      ),
      h('div', { className: 'dsh-mcp-compactor-note' },
        t('开启后会自动识别并精简受支持的命令、测试与构建输出，无需手动配置。')),
      status ? h(CompactorCommandCheck, { call, platform: status.supportedFilterSpecs?.[0]?.admission?.currentPlatform }) : null,
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, shadowView ? t('预计节省') : t('实际节省')),
        totalCalls !== null && totalCalls > 0
          ? h('span', { className: 'dsh-mcp-compactor-card-meta' }, t('共观察 {count} 次调用', { count: totalCalls }))
          : null,
      ),
      shadowView
        ? h('div', { className: 'dsh-mcp-compactor-stats-strip' },
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(shadowSavedBytes)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计可减少')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              shadowSavedBytes === null
                ? t('数据未知')
                : shadowSavingsPct
                  ? t('约可缩减 {rate} · 命中 {count} 次', { rate: shadowSavingsPct, count: shadowMatches ?? '—' })
                  : t('命中 {count} 次', { count: shadowMatches ?? '—' })),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(shadowSavedTokens)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计节省 Token')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('按输出文本估算')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, shadowMatches === null ? '—' : String(shadowMatches)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('预计精简次数')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' }, t('未改动模型看到的输出')),
          ),
        )
        : h('div', { className: 'dsh-mcp-compactor-stats-strip' },
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorBytes(savedBytes)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('实际减少')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              savedBytes === null
                ? t('数据未知')
                : replaced !== null && replaced > 0
                  ? (savingsPct
                    ? t('缩减 {rate} · 精简 {count} 次', { rate: savingsPct, count: replaced })
                    : t('已精简 {count} 次', { count: replaced }))
                  : t('还没有精简过输出')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' }, formatCompactorTokens(savedTokens)),
            h('div', { className: 'dsh-mcp-ctx-stat-label' }, t('节省 Token')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              savedTokens === null ? t('数据未知') : t('按输出文本估算')),
          ),
          h('div', { className: 'dsh-mcp-ctx-stat' },
            h('div', { className: 'dsh-mcp-ctx-stat-value' },
              netSavedBytes === null ? '—' : formatCompactorBytes(Math.abs(netSavedBytes))),
            h('div', { className: 'dsh-mcp-ctx-stat-label' },
              netSavedBytes !== null && netSavedBytes < 0 ? t('回读后多用') : t('回读后净节省')),
            h('div', { className: 'dsh-mcp-ctx-stat-note' },
              netSavedBytes === null
                ? t('数据未知')
                : recalled !== null && recalled > 0
                  ? (recallCostBytes !== null
                    ? t('回读 {count} 次 · 回读 {bytes}', { count: recalled, bytes: formatCompactorBytes(recallCostBytes) })
                    : t('回读 {count} 次', { count: recalled }))
                  : t('未回读原文')),
          ),
        ),
      renderTrends(),
      compactorInsights(statsData.insights?.[displayMode], shadowView),
    ),

    h('div', { className: 'dsh-mcp-compactor-card' },
      h('div', { className: 'dsh-mcp-compactor-card-head' },
        h('div', { className: 'dsh-mcp-compactor-card-title' }, t('原文回读')),
        h('span', { className: 'dsh-mcp-compactor-card-meta' },
          t('已保留 {count} 条 · {bytes}', { count: sidecar.count ?? 0, bytes: formatCompactorBytes(sidecar.totalBytes ?? 0) })),
      ),
      h('div', { className: 'dsh-mcp-compactor-sidecar-meta' },
        h('span', null, t('已保留 {count} 条', { count: sidecar.count ?? 0 })),
        h('span', null, t('占用空间 {bytes}', { bytes: formatCompactorBytes(sidecar.totalBytes ?? 0) })),
        h(Btn, {
          cls: 'sm',
          icon: 'trash',
          disabled: clearing || loading || (sidecar.count ?? 0) === 0,
          onClick: clearSidecar,
          children: clearing ? t('清理中…') : t('清理缓存'),
        }),
      ),
    ),
  );
};
