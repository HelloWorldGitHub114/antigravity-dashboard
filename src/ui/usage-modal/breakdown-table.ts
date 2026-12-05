import {
  formatRateSummary,
  formatUsd,
  resolveModelPricing,
} from '../../shared/model-pricing.ts';
import type { AggregationQuery, UsageDayIndex } from './aggregator.ts';
import { createDomNode } from './dom-shell.ts';
import { formatModelName, variantLabel, type UsagePalette } from './palette.ts';
import { formatQuotaCycleEmptyMessage } from './quota-cycle.ts';
import type { ModelCostBucket, UsageDomContext } from './types.ts';

export function renderChartSummaryAndTable(
  ctx: UsageDomContext,
  dayIndex: UsageDayIndex,
  palette: UsagePalette,
  chartSummary: HTMLElement,
  getQuery: () => AggregationQuery,
  onSelectProject?: (projectKey: string) => void,
): void {
  const { $, view, state, w, full, compactNum } = ctx;
  if (!state.value) return;

  const isCycle = state.period === 'cycle';
  const dim = isCycle ? 'model' : state.dimension;
  const tableHead = $('table-head');
  const tableBody = $('table-body');
  if (!tableHead || !tableBody) return;

  const resetBtn = $('reset-drilldown');
  if (resetBtn) {
    resetBtn.hidden = !state.selectedBar;
    resetBtn.textContent = w('显示全部时段', 'Show all');
  }

  if (!state.currentBuckets.length) {
    if (isCycle) {
      chartSummary.replaceChildren(
        createDomNode(
          'span',
          'muted',
          state.cycleLoading
            ? w('正在加载额度周期数据…', 'Loading quota cycle usage…')
            : state.cycleError || formatQuotaCycleEmptyMessage(state.cycleData, state.cycleWindow, w),
        ),
      );
      tableHead.replaceChildren();
      tableBody.replaceChildren();
      const emptyTr = createDomNode('tr');
      const emptyTd = createDomNode(
        'td',
        'muted',
        state.cycleLoading
          ? w('正在加载额度周期模型明细…', 'Loading quota cycle breakdown…')
          : state.cycleError || formatQuotaCycleEmptyMessage(state.cycleData, state.cycleWindow, w),
      );
      emptyTd.style.textAlign = 'center';
      emptyTd.style.padding = '18px';
      emptyTr.append(emptyTd);
      tableBody.append(emptyTr);
    }
    return;
  }

  const query = getQuery();
  const activeTotals = isCycle
    ? state.selectedBar || state.cycleRangeTotals || state.currentBuckets[0]
    : state.selectedBar
      ? dayIndex.totals(state.selectedBar.from, state.selectedBar.to, query, true)
      : dayIndex.totals(state.currentBuckets[0].from, state.currentBuckets.at(-1)!.to, query, true);
  const rangeLabelStr = state.selectedBar
    ? state.selectedBar.displayRange ||
      (state.selectedBar.from === state.selectedBar.to
        ? state.selectedBar.from
        : `${state.selectedBar.from} – ${state.selectedBar.to}`)
    : '';

  const showSummaryCost =
    dim !== 'project' &&
    (activeTotals.pricedTokens > 0 || activeTotals.total === 0) &&
    !(dim === 'user' && state.disabledUsers.size > 0);
  const summaryCostText = showSummaryCost
    ? ` · ${formatUsd(activeTotals.costUsd, { approx: true })}${activeTotals.unpricedTokens > 0 ? '+' : ''}`
    : '';
  chartSummary.replaceChildren(
    createDomNode('strong', '', `${compactNum(activeTotals.total)} Token`),
    ...(summaryCostText ? [createDomNode('strong', 'cost-inline', summaryCostText)] : []),
    document.createTextNode(
      ` · ${w(`${full(activeTotals.requests)} 次请求`, `${full(activeTotals.requests)} requests`)}${rangeLabelStr ? ` · ${rangeLabelStr}` : ''}`,
    ),
  );

  const focusedGroup =
    (view.activeElement as Element | null)?.closest?.<HTMLElement>('tr.model-group-row')?.dataset.modelGroup || null;
  const bodyFrag = document.createDocumentFragment();

  if (dim === 'project') {
    tableHead.replaceChildren(
      ...[
        w('项目', 'Project'),
        w('总 Token', 'Total tokens'),
        w('占比', 'Share'),
        w('会话数', 'Sessions'),
        w('请求次数', 'Requests'),
        w('来源 / 详情', 'Type / Detail'),
      ].map((label) => createDomNode('th', '', label)),
    );
    if (state.projectLoading && !state.projectOverview) {
      const tr = createDomNode('tr');
      const td = createDomNode('td', 'muted', w('正在统计项目用量…', 'Loading project statistics…'));
      td.colSpan = 6;
      td.style.textAlign = 'center';
      tr.append(td);
      bodyFrag.append(tr);
    } else if (state.projectError) {
      const tr = createDomNode('tr');
      const td = createDomNode('td', 'muted', state.projectError);
      td.colSpan = 6;
      td.style.textAlign = 'center';
      tr.append(td);
      bodyFrag.append(tr);
    } else {
      const metaByKey = new Map((state.projectOverview?.projects || []).map((p) => [p.projectKey, p]));
      const activeFrom = state.selectedBar?.from || state.currentBuckets[0]?.from || '';
      const activeTo = state.selectedBar?.to || state.currentBuckets.at(-1)?.to || '';
      const overviewMatchesActiveRange = Boolean(
        !state.selectedBar ||
          (state.projectOverview && state.projectOverview.from === activeFrom && state.projectOverview.to === activeTo),
      );
      const rows = Object.entries(activeTotals.projects || {}).sort((a, b) => b[1].total - a[1].total);
      const kindLabel = (kind: string | undefined): string =>
        kind === 'conversations'
          ? w('独立会话', 'conversations')
          : kind === 'cli'
            ? 'cli'
            : kind === 'remote'
              ? w('远程项目', 'Remote')
              : w('工作区', 'Workspace');
      for (const [pKey, r] of rows) {
        const meta = metaByKey.get(pKey);
        const row = createDomNode(
          'tr',
          `project-row${state.selectedProjectKey === pKey ? ' is-selected' : ''}`,
        );
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.setAttribute('aria-pressed', String(state.selectedProjectKey === pKey));
        row.dataset.projectKey = pKey;
        const handleSelect = () => onSelectProject?.(pKey);
        row.addEventListener('click', handleSelect);
        row.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleSelect();
          }
        });
        const label = createDomNode('td');
        const dot = createDomNode('span', 'dot');
        dot.style.setProperty('--model-color', palette.projectColor(pKey));
        label.append(dot, document.createTextNode(meta?.name || pKey));
        const share = activeTotals.total ? `${((r.total / activeTotals.total) * 100).toFixed(1)}%` : '0%';
        const actionTd = createDomNode('td');
        actionTd.append(
          createDomNode('span', 'project-kind-badge', kindLabel(meta?.kind)),
          document.createTextNode(' '),
          createDomNode(
            'span',
            'project-open-cue',
            state.selectedProjectKey === pKey ? w('已选中', 'Selected') : w('查看详情 ▸', 'Inspect ▸'),
          ),
        );
        const detailMatchesActiveRange = Boolean(
          state.projectDetail &&
            state.projectDetail.projectKey === pKey &&
            state.projectDetail.from === activeFrom &&
            state.projectDetail.to === activeTo,
        );
        const convTd = createDomNode(
          'td',
          overviewMatchesActiveRange || detailMatchesActiveRange ? '' : 'muted',
          overviewMatchesActiveRange
            ? full(meta?.conversationCount ?? 0)
            : detailMatchesActiveRange
              ? full(state.projectDetail!.conversations.length)
              : '—',
        );
        if (!overviewMatchesActiveRange && !detailMatchesActiveRange) {
          convTd.title = w(
            '下钻时段需点击查看详情以统计该时段精确会话数',
            'Inspect project to load exact session count for this drill-down range',
          );
        }
        row.append(
          label,
          createDomNode('td', '', full(r.total)),
          createDomNode('td', '', share),
          convTd,
          createDomNode('td', '', full(r.requests)),
          actionTd,
        );
        bodyFrag.append(row);
      }
    }
  } else if (dim === 'user') {
    tableHead.replaceChildren(
      ...[
        w('用户 / 账号', 'User / Account'),
        w('总 Token', 'Total tokens'),
        w('占比', 'Share'),
        w('未缓存输入', 'Uncached input'),
        w('缓存读取', 'Cache read'),
        w('输出', 'Output'),
        w('请求次数', 'Requests'),
      ].map((label) => createDomNode('th', '', label)),
    );
    for (const [u, r] of Object.entries(activeTotals.users).sort((a, b) => b[1].total - a[1].total)) {
      const row = createDomNode('tr');
      const label = createDomNode('td');
      const dot = createDomNode('span', 'dot');
      dot.style.setProperty('--model-color', palette.userColor(u));
      if (u === 'legacy') dot.classList.add('legacy');
      label.append(dot, document.createTextNode(palette.userDisplayName(u, state.value, w)));
      const share = activeTotals.total ? `${((r.total / activeTotals.total) * 100).toFixed(1)}%` : '0%';
      row.append(
        label,
        createDomNode('td', '', full(r.total)),
        createDomNode('td', '', share),
        createDomNode('td', '', full(r.uncached)),
        createDomNode('td', '', full(r.cacheRead)),
        createDomNode('td', '', full(r.output)),
        createDomNode('td', '', full(r.requests)),
      );
      bodyFrag.append(row);
    }
  } else if (state.modelViewMode === 'detailed') {
    const activeToDate = isCycle
      ? state.cycleData?.slices?.at(-1)?.date || state.value.today
      : state.selectedBar?.to || state.currentBuckets.at(-1)?.to || state.value.today;
    const makeCostTd = (
      costBucket: ModelCostBucket | undefined,
      totalTokens: number,
      sampleModel: string,
    ): HTMLTableCellElement => {
      const hasPriced = (costBucket?.pricedTokens ?? 0) > 0;
      const text = totalTokens <= 0 ? '$0.00' : hasPriced ? `${formatUsd(costBucket!.costUsd)}${costBucket!.unpricedTokens > 0 ? '+' : ''}` : '—';
      const td = createDomNode('td', hasPriced || totalTokens <= 0 ? 'cost-cell' : 'cost-cell muted', text);
      const pricing = resolveModelPricing(sampleModel, activeToDate, state.pricingOverrides);
      if (pricing) {
        const rateText = formatRateSummary(pricing.rates, ctx.zh());
        const exact = hasPriced ? `${formatUsd(costBucket!.costUsd, { precise: true })} · ` : '';
        const note = ctx.zh() ? pricing.noteZh : pricing.noteEn;
        td.title = `${exact}${rateText}${note ? ` (${note})` : ''}`;
      } else {
        td.title = w('未收录公开单价，可点击右上角 $ 自定义', 'No built-in rate; click $ in header to configure');
      }
      return td;
    };

    tableHead.replaceChildren(
      ...[
        w('模型', 'Model'),
        w('总 Token', 'Total tokens'),
        w('等效花费', 'Est. cost'),
        w('未缓存输入', 'Uncached input'),
        w('缓存读取', 'Cache read'),
        w('缓存写入', 'Cache write'),
        w('输出', 'Output'),
      ].map((label) => createDomNode('th', '', label)),
    );
    for (const [model, r] of Object.entries(activeTotals.models).sort((a, b) => b[1].total - a[1].total)) {
      const row = createDomNode('tr');
      const label = createDomNode('td');
      const dot = createDomNode('span', 'dot');
      dot.style.setProperty('--model-color', palette.modelColor(model, state.modelViewMode));
      label.append(dot, document.createTextNode(formatModelName(model)));
      row.append(
        label,
        createDomNode('td', '', full(r.total)),
        makeCostTd(activeTotals.modelCosts?.[model], r.total, model),
        ...[r.uncached, r.cacheRead, r.cacheWrite, r.output].map((n) => createDomNode('td', '', full(n))),
      );
      bodyFrag.append(row);
    }
  } else {
    const activeToDate = isCycle
      ? state.cycleData?.slices?.at(-1)?.date || state.value.today
      : state.selectedBar?.to || state.currentBuckets.at(-1)?.to || state.value.today;
    const makeCostTd = (
      costBucket: ModelCostBucket | undefined,
      totalTokens: number,
      sampleModel: string,
    ): HTMLTableCellElement => {
      const hasPriced = (costBucket?.pricedTokens ?? 0) > 0;
      const text = totalTokens <= 0 ? '$0.00' : hasPriced ? `${formatUsd(costBucket!.costUsd)}${costBucket!.unpricedTokens > 0 ? '+' : ''}` : '—';
      const td = createDomNode('td', hasPriced || totalTokens <= 0 ? 'cost-cell' : 'cost-cell muted', text);
      const pricing = resolveModelPricing(sampleModel, activeToDate, state.pricingOverrides);
      if (pricing) {
        const rateText = formatRateSummary(pricing.rates, ctx.zh());
        const exact = hasPriced ? `${formatUsd(costBucket!.costUsd, { precise: true })} · ` : '';
        const note = ctx.zh() ? pricing.noteZh : pricing.noteEn;
        td.title = `${exact}${rateText}${note ? ` (${note})` : ''}`;
      } else {
        td.title = w('未收录公开单价，可点击右上角 $ 自定义', 'No built-in rate; click $ in header to configure');
      }
      return td;
    };

    tableHead.replaceChildren(
      ...[
        w('模型', 'Model'),
        w('总 Token', 'Total tokens'),
        w('等效花费', 'Est. cost'),
        w('未缓存输入', 'Uncached input'),
        w('缓存读取', 'Cache read'),
        w('缓存写入', 'Cache write'),
        w('输出', 'Output'),
      ].map((label) => createDomNode('th', '', label)),
    );
    for (const [groupKey, r] of Object.entries(activeTotals.models).sort((a, b) => b[1].total - a[1].total)) {
      const variants = Object.entries(activeTotals.modelVariants?.[groupKey] || {}).sort(
        (a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]),
      );
      const isExpanded = state.expandedModelGroups.has(groupKey);
      const row = createDomNode('tr', 'model-group-row');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', String(isExpanded));
      row.dataset.modelGroup = groupKey;
      const toggle = () => {
        if (state.expandedModelGroups.has(groupKey)) state.expandedModelGroups.delete(groupKey);
        else state.expandedModelGroups.add(groupKey);
        renderChartSummaryAndTable(ctx, dayIndex, palette, chartSummary, getQuery);
      };
      row.addEventListener('click', toggle);
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          toggle();
        }
      });
      const label = createDomNode('td');
      const dot = createDomNode('span', 'dot');
      dot.style.setProperty('--model-color', palette.modelColor(groupKey, state.modelViewMode));
      const countText = w(
        `${variants.length} 个后缀`,
        `${variants.length} ${variants.length === 1 ? 'variant' : 'variants'}`,
      );
      const chevron = createDomNode('span', 'model-group-chevron', isExpanded ? '▾' : '▸');
      chevron.setAttribute('aria-hidden', 'true');
      label.append(
        dot,
        createDomNode('span', 'model-group-name', groupKey),
        createDomNode('span', 'model-variant-count', countText),
        chevron,
      );
      const sampleModel = variants[0]?.[0] || groupKey;
      row.append(
        label,
        createDomNode('td', '', full(r.total)),
        makeCostTd(activeTotals.modelCosts?.[groupKey], r.total, sampleModel),
        ...[r.uncached, r.cacheRead, r.cacheWrite, r.output].map((n) => createDomNode('td', '', full(n))),
      );
      bodyFrag.append(row);

      if (isExpanded) {
        for (const [rawModel, vr] of variants) {
          const vRow = createDomNode('tr', 'model-variant-row');
          const vLabel = createDomNode('td');
          const branch = createDomNode('span', 'variant-branch', '└');
          branch.setAttribute('aria-hidden', 'true');
          const share = r.total ? `${((vr.total / r.total) * 100).toFixed(1)}%` : '0%';
          vLabel.append(
            branch,
            createDomNode('span', 'variant-name', variantLabel(rawModel, groupKey)),
            createDomNode('span', 'variant-share', share),
          );
          vRow.append(
            vLabel,
            createDomNode('td', '', full(vr.total)),
            makeCostTd(activeTotals.variantCosts?.[groupKey]?.[rawModel], vr.total, rawModel),
            ...[vr.uncached, vr.cacheRead, vr.cacheWrite, vr.output].map((n) => createDomNode('td', '', full(n))),
          );
          bodyFrag.append(vRow);
        }
      }
    }
  }

  tableBody.replaceChildren(bodyFrag);
  if (focusedGroup) {
    for (const tr of tableBody.querySelectorAll<HTMLElement>('tr.model-group-row')) {
      if (tr.dataset.modelGroup === focusedGroup) {
        tr.focus({ preventScroll: true });
        break;
      }
    }
  }
}
