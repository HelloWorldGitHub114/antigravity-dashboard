import { shortEta } from '../../shared/quota-forecast.ts';
import { createDomNode } from './dom-shell.ts';
import { formatQuotaCycleEmptyMessage, formatQuotaCycleRange } from './quota-cycle.ts';
import {
  buildQuotaTrendGeometry,
  classifyQuotaTone,
  findNearestQuotaTrendPoint,
  focusQuotaTrendView,
  formatQuotaTrendDateTime,
  panQuotaTrendView,
  zoomQuotaTrendView,
  type QuotaTrendPlotPoint,
  type QuotaTrendTone,
} from './quota-trend-helpers.ts';
import type { TooltipController } from './tooltip.ts';
import type { UsageDomContext } from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_HEIGHT = 176;

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
  txt?: string,
): SVGElementTagNameMap[K] {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (txt !== undefined) n.textContent = txt;
  return n;
}

function toneCssVar(tone: QuotaTrendTone): string {
  if (tone === 'red') return 'var(--pulse-quota-red, var(--pulse-danger))';
  if (tone === 'yellow') return 'var(--pulse-quota-yellow, var(--pulse-warning))';
  return 'var(--pulse-quota-green, var(--pulse-success))';
}

interface ActivePanSession {
  cycleStartAt: number;
  cycleEndAt: number;
  downClientX: number;
  rectWidth: number;
  plotW: number;
  svgWidth: number;
  downViewStart: number;
  downViewEnd: number;
  moved: boolean;
}

const activePans = new WeakMap<HTMLElement, ActivePanSession>();

/**
 * 在「用量详情」中渲染基于本地被动缓存的可折叠剩余额度趋势与线性预测卡片，
 * 支持单击节点聚焦放大、放大后左键按住平移与滚轮无级缩放（未放大时不拦截页面滚动）。
 */
export function renderQuotaTrend(ctx: UsageDomContext, tooltip: TooltipController): void {
  const { $, view, text, state, w } = ctx;
  const section = $('quota-trend-section');
  const toggleBtn = $<HTMLButtonElement>('quota-trend-toggle');
  const contentEl = $('quota-trend-content');
  const controlsEl = $('quota-trend-controls');
  const actionsEl = $('quota-trend-actions');
  const zoomInBtn = $<HTMLButtonElement>('quota-trend-zoom-in');
  const zoomOutBtn = $<HTMLButtonElement>('quota-trend-zoom-out');
  const resetZoomBtn = $<HTMLButtonElement>('quota-trend-reset-zoom');
  const statusEl = $('quota-trend-status');
  const host = $('quota-trend-chart');
  const legendEl = $('quota-trend-legend');
  if (!section || !host) return;

  if (state.tab !== 'details') {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  toggleBtn?.setAttribute('aria-expanded', String(state.quotaTrendExpanded));
  if (contentEl) contentEl.hidden = !state.quotaTrendExpanded;
  // 在「额度周期」粒度的顶部栏已显示额度池与周/5h 切换，卡片内不再重复堆控件
  if (controlsEl) controlsEl.hidden = state.period === 'cycle';
  for (const b of view.querySelectorAll<HTMLElement>('[data-quota-card-window]')) {
    b.setAttribute('aria-pressed', String(b.dataset.quotaCardWindow === state.cycleWindow));
  }

  const snap = state.cycleData;
  const tz = snap?.timeZone || state.value?.timeZone || 'Asia/Shanghai';
  const windowLabel =
    state.cycleWindow === '5h' ? w('5h 窗口', '5h window') : w('周窗口', 'Weekly window');
  const groupName = snap?.selectedGroupName || '';
  const cycleRange =
    snap?.cycle && state.period !== 'cycle' ? formatQuotaCycleRange(snap.cycle, tz) : '';
  text('quota-trend-title', w('剩余额度趋势', 'Remaining Quota Trend'));
  text('quota-trend-subtitle', [groupName, windowLabel, cycleRange].filter(Boolean).join(' · '));

  const cycleKey = snap?.cycle
    ? `${snap.cycle.groupId}:${snap.cycle.window}:${snap.cycle.startAt}:${snap.cycle.endAt}`
    : '';
  if (cycleKey !== state.quotaTrendViewKey) {
    state.quotaTrendViewKey = cycleKey;
    state.quotaTrendViewStart = null;
    state.quotaTrendViewEnd = null;
  }

  if (statusEl) {
    statusEl.className = 'quota-trend-status';
    statusEl.textContent = '';
    statusEl.hidden = true;
    statusEl.removeAttribute('title');
  }
  if (legendEl) {
    legendEl.replaceChildren();
    legendEl.hidden = true;
  }

  const rawPoints = snap?.quotaHistory || [];
  const existingPan = activePans.get(host);
  const measuredW = state.quotaTrendExpanded ? Math.round(host.clientWidth || 0) : 0;
  const svgWidth = existingPan?.svgWidth ?? (measuredW >= 320 ? measuredW : 640);

  const geo = snap?.cycle
    ? buildQuotaTrendGeometry({
        cycle: snap.cycle,
        points: rawPoints,
        timeZone: tz,
        viewStartAt: state.quotaTrendViewStart,
        viewEndAt: state.quotaTrendViewEnd,
        width: svgWidth,
        height: CHART_HEIGHT,
      })
    : null;

  if (actionsEl) {
    actionsEl.hidden = !(state.quotaTrendExpanded && geo?.isZoomed);
  }
  if (zoomInBtn) {
    const label = w('放大', 'Zoom in');
    zoomInBtn.setAttribute('aria-label', label);
    zoomInBtn.title = label;
  }
  if (zoomOutBtn) {
    const label = w('缩小', 'Zoom out');
    zoomOutBtn.setAttribute('aria-label', label);
    zoomOutBtn.title = label;
  }
  if (resetZoomBtn) {
    resetZoomBtn.textContent = w('还原', 'Reset');
  }

  if (statusEl && snap?.cycle && geo) {
    const rem =
      typeof geo.latestRemaining === 'number'
        ? geo.latestRemaining
        : typeof snap.cycle.remaining === 'number' && Number.isFinite(snap.cycle.remaining)
          ? Math.max(0, Math.min(1, snap.cycle.remaining))
          : null;
    const remTone = classifyQuotaTone(rem);
    const remText = rem !== null ? w(`剩 ${Math.round(rem * 100)}%`, `${Math.round(rem * 100)}% left`) : '';
    let statusText = remText;
    let statusTone: QuotaTrendTone | 'muted' = remTone;

    if (snap.cycle.idle) {
      statusText = w('满额空闲 100%', 'Idle 100%');
      statusTone = 'green';
    } else if (snap.cycle.source === 'live' && geo.forecast) {
      const f = geo.forecast;
      if (f.willExhaust) {
        statusText = [remText, w(`预计 ${shortEta(f.exhaustInMs)} 后耗尽`, `Depletes in ${shortEta(f.exhaustInMs)}`)]
          .filter(Boolean)
          .join(' · ');
        statusTone = 'red';
        if (f.earlyByMs !== null) {
          statusEl.title = w(
            `较周期重置提前约 ${shortEta(f.earlyByMs)}（按当前消耗节奏估算）`,
            `${shortEta(f.earlyByMs)} before reset at current pace`,
          );
        }
      } else if (f.warmingUp) {
        statusText = [remText, w('预热中', 'Warming up')].filter(Boolean).join(' · ');
        statusTone = rem !== null ? remTone : 'muted';
      } else if (f.forecastReady && f.outlook !== 'idle' && typeof f.projectedRemaining === 'number') {
        statusText = [
          remText,
          w(`预计结束剩 ${Math.round(f.projectedRemaining * 100)}%`, `Est. ${Math.round(f.projectedRemaining * 100)}% left`),
        ]
          .filter(Boolean)
          .join(' · ');
        statusTone = f.outlook === 'tight' ? 'yellow' : remTone;
      }
    }

    if (statusText) {
      statusEl.hidden = false;
      statusEl.className = `quota-trend-status is-${statusTone}`;
      statusEl.textContent = statusText;
    }
  }

  if (!state.quotaTrendExpanded) return;

  if (state.cycleLoading && !snap?.cycle) {
    host.replaceChildren(createDomNode('div', 'quota-trend-empty', w('正在加载额度走势…', 'Loading quota trend…')));
    return;
  }

  if (!snap?.cycle || !geo) {
    host.replaceChildren(
      createDomNode('div', 'quota-trend-empty', formatQuotaCycleEmptyMessage(snap, state.cycleWindow, w)),
    );
    return;
  }

  if (!rawPoints.length) {
    host.replaceChildren(
      createDomNode(
        'div',
        'quota-trend-empty',
        w('该周期暂无本地缓存额度采样记录', 'No cached quota samples recorded in this cycle'),
      ),
    );
    return;
  }

  const cycle = snap.cycle;
  const strokeColor = toneCssVar(geo.tone);
  const svg = svgEl('svg', {
    viewBox: `0 0 ${geo.width} ${geo.height}`,
    width: '100%',
    height: geo.height,
  });
  svg.style.overflow = 'visible';

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'quota-trend-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.append(
    svgEl('stop', { offset: '0%', 'stop-color': strokeColor, 'stop-opacity': '0.26' }),
    svgEl('stop', { offset: '100%', 'stop-color': strokeColor, 'stop-opacity': '0.02' }),
  );
  const clip = svgEl('clipPath', { id: 'quota-trend-plot-clip' });
  clip.append(
    svgEl('rect', {
      x: geo.padL.toFixed(1),
      y: (geo.padT - 4).toFixed(1),
      width: geo.plotW.toFixed(1),
      height: (geo.plotH + 8).toFixed(1),
    }),
  );
  defs.append(grad, clip);
  svg.append(defs);

  // Y 轴五条基准线（0% / 25% / 50% / 75% / 100%）
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const gy = geo.padT + geo.plotH * (1 - r);
    const isMajor = r === 0 || r === 0.5 || r === 1;
    svg.append(
      svgEl('line', {
        x1: geo.padL,
        y1: gy.toFixed(1),
        x2: geo.padL + geo.plotW,
        y2: gy.toFixed(1),
        stroke: 'var(--pulse-separator)',
        'stroke-opacity': isMajor ? '1' : '0.45',
        'stroke-width': '1',
        ...(isMajor ? {} : { 'stroke-dasharray': '2 3' }),
      }),
    );
    if (isMajor) {
      svg.append(
        svgEl(
          'text',
          {
            x: geo.padL - 6,
            y: (gy + 3).toFixed(1),
            'text-anchor': 'end',
            fill: 'var(--pulse-muted)',
            'font-size': '9.5',
          },
          `${Math.round(r * 100)}%`,
        ),
      );
    }
  }

  // 绘图裁剪组：放大/平移时折线与渐变平滑穿过左右边界
  const plotGroup = svgEl('g', { 'clip-path': 'url(#quota-trend-plot-clip)' });

  if (geo.nowX !== null) {
    plotGroup.append(
      svgEl('line', {
        x1: geo.nowX.toFixed(1),
        y1: geo.padT,
        x2: geo.nowX.toFixed(1),
        y2: geo.baseY,
        stroke: 'var(--pulse-muted)',
        'stroke-opacity': '0.5',
        'stroke-width': '1',
        'stroke-dasharray': '3 3',
      }),
    );
  }

  if (geo.areaD && geo.pathD) {
    plotGroup.append(
      svgEl('path', { d: geo.areaD, fill: 'url(#quota-trend-area-grad)', class: 'quota-trend-area' }),
      svgEl('path', {
        d: geo.pathD,
        fill: 'none',
        stroke: strokeColor,
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        class: 'quota-trend-line',
      }),
    );
  }

  const fSeg = geo.forecastSegment;
  if (fSeg) {
    const segColor = toneCssVar(fSeg.tone);
    plotGroup.append(
      svgEl('line', {
        x1: fSeg.x1.toFixed(1),
        y1: fSeg.y1.toFixed(1),
        x2: fSeg.x2.toFixed(1),
        y2: fSeg.y2.toFixed(1),
        stroke: segColor,
        'stroke-opacity': '0.85',
        'stroke-width': '1.8',
        'stroke-dasharray': '4 3',
        'stroke-linecap': 'round',
        class: 'quota-trend-forecast-line',
      }),
    );
  }
  svg.append(plotGroup);

  if (geo.nowX !== null) {
    svg.append(
      svgEl(
        'text',
        {
          x: geo.nowX.toFixed(1),
          y: Math.max(9, geo.padT - 5),
          'text-anchor': 'middle',
          fill: 'var(--pulse-muted)',
          'font-size': '9',
        },
        w('现在', 'Now'),
      ),
    );
  }

  const crosshair = svgEl('line', {
    class: 'hourly-crosshair',
    x1: '0',
    y1: geo.padT,
    x2: '0',
    y2: geo.baseY,
    stroke: strokeColor,
    'stroke-opacity': '0.5',
    'stroke-width': '1',
    'stroke-dasharray': '2 2',
  });
  crosshair.style.opacity = '0';

  const focusRing = svgEl('circle', {
    class: 'hourly-focus-ring',
    cx: '0',
    cy: '0',
    r: '5.5',
    fill: 'none',
    stroke: strokeColor,
    'stroke-opacity': '0.75',
    'stroke-width': '1.5',
  });
  focusRing.style.opacity = '0';
  svg.append(crosshair);

  const visiblePoints = geo.points.filter((pt) => pt.inView);
  const circleMap = new Map<QuotaTrendPlotPoint, { c: SVGCircleElement; baseR: string }>();
  visiblePoints.forEach((pt, idx) => {
    const isEdge = idx === 0 || idx === visiblePoints.length - 1;
    const baseR = visiblePoints.length === 1 ? '4' : isEdge || geo.isZoomed ? '3' : '2.2';
    const c = svgEl('circle', {
      class: 'hourly-pt',
      cx: pt.x.toFixed(1),
      cy: pt.y.toFixed(1),
      r: baseR,
      fill: strokeColor,
      'fill-opacity': isEdge || geo.isZoomed ? '1' : '0.85',
    });
    svg.append(c);
    circleMap.set(pt, { c, baseR });
  });

  let forecastDot: SVGCircleElement | null = null;
  const forecastDotVisible = Boolean(
    fSeg && fSeg.x2 >= geo.padL - 1 && fSeg.x2 <= geo.padL + geo.plotW + 1,
  );
  if (fSeg && forecastDotVisible) {
    forecastDot = svgEl('circle', {
      class: 'quota-trend-forecast-dot',
      cx: fSeg.x2.toFixed(1),
      cy: fSeg.y2.toFixed(1),
      r: '3.6',
      fill: 'var(--pulse-background)',
      stroke: toneCssVar(fSeg.tone),
      'stroke-width': '2',
    });
    svg.append(forecastDot);
  }
  svg.append(focusRing);

  for (const tk of geo.ticks) {
    svg.append(
      svgEl(
        'text',
        {
          x: tk.x.toFixed(1),
          y: geo.height - 5,
          'text-anchor': tk.ratio === 0 ? 'start' : tk.ratio === 1 ? 'end' : 'middle',
          fill: 'var(--pulse-muted)',
          'font-size': '9.5',
        },
        tk.label,
      ),
    );
  }

  const overlay = svgEl('rect', {
    class: `quota-trend-overlay ${geo.isZoomed ? 'is-pan' : 'is-focus'}`,
    x: geo.padL.toFixed(1),
    y: geo.padT.toFixed(1),
    width: geo.plotW.toFixed(1),
    height: geo.plotH.toFixed(1),
    fill: 'transparent',
  });
  if (existingPan) overlay.classList.add('is-dragging');
  svg.append(overlay);

  let activeHovered: { c: SVGCircleElement; baseR: string } | null = null;
  let activeForecastHovered = false;

  const clearHover = (): void => {
    crosshair.style.opacity = '0';
    focusRing.style.opacity = '0';
    if (activeHovered) {
      activeHovered.c.setAttribute('r', activeHovered.baseR);
      activeHovered = null;
    }
    if (activeForecastHovered && forecastDot) {
      forecastDot.setAttribute('r', '3.6');
      activeForecastHovered = false;
    }
    tooltip.hide();
  };

  const clientToPlotX = (clientX: number): number => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return geo.padL;
    const svgX = ((clientX - rect.left) / rect.width) * geo.width;
    return Math.max(geo.padL, Math.min(geo.padL + geo.plotW, svgX));
  };

  const snapHoverAt = (svgX: number): void => {
    const nearestPt = findNearestQuotaTrendPoint(geo.points, svgX, 44);
    const ptDist = nearestPt ? Math.abs(nearestPt.x - svgX) : Infinity;
    const fDist = fSeg && forecastDot ? Math.abs(fSeg.x2 - svgX) : Infinity;

    if (fSeg && forecastDot && fDist <= 44 && fDist < ptDist) {
      if (activeHovered) {
        activeHovered.c.setAttribute('r', activeHovered.baseR);
        activeHovered = null;
      }
      const segColor = toneCssVar(fSeg.tone);
      crosshair.setAttribute('x1', fSeg.x2.toFixed(1));
      crosshair.setAttribute('x2', fSeg.x2.toFixed(1));
      crosshair.setAttribute('stroke', segColor);
      crosshair.style.opacity = '1';
      focusRing.setAttribute('cx', fSeg.x2.toFixed(1));
      focusRing.setAttribute('cy', fSeg.y2.toFixed(1));
      focusRing.setAttribute('stroke', segColor);
      focusRing.style.opacity = '1';
      forecastDot.setAttribute('r', '4.8');
      activeForecastHovered = true;

      const nodes: Node[] = fSeg.willExhaust
        ? [
            createDomNode(
              'div',
              'tip-title',
              w(
                `预计耗尽 · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`,
                `Projected depletion · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`,
              ),
            ),
            createDomNode('strong', '', w(`约 ${shortEta(fSeg.exhaustInMs)} 后耗尽`, `Depletes in ${shortEta(fSeg.exhaustInMs)}`)),
            createDomNode(
              'div',
              'muted',
              w(`较周期重置提前 ${shortEta(fSeg.earlyByMs)}（按当前节奏）`, `${shortEta(fSeg.earlyByMs)} before reset (current pace)`),
            ),
          ]
        : [
            createDomNode(
              'div',
              'tip-title',
              w(`周期重置 · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`, `Cycle reset · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`),
            ),
            createDomNode('strong', '', w(`预计结束剩 ${fSeg.endPct.toFixed(0)}%`, `Est. ${fSeg.endPct.toFixed(0)}% left`)),
            createDomNode('div', 'muted', w('按当前周期消耗节奏线性外推', 'Linear projection at current pace')),
          ];
      tooltip.showNodes(forecastDot, nodes);
      return;
    }

    if (activeForecastHovered && forecastDot) {
      forecastDot.setAttribute('r', '3.6');
      activeForecastHovered = false;
    }

    if (!nearestPt) {
      clearHover();
      return;
    }
    const circleRef = circleMap.get(nearestPt);
    if (!circleRef) {
      clearHover();
      return;
    }
    if (activeHovered && activeHovered !== circleRef) {
      activeHovered.c.setAttribute('r', activeHovered.baseR);
    }
    activeHovered = circleRef;
    circleRef.c.setAttribute('r', '4.4');

    crosshair.setAttribute('x1', nearestPt.x.toFixed(1));
    crosshair.setAttribute('x2', nearestPt.x.toFixed(1));
    crosshair.setAttribute('stroke', strokeColor);
    crosshair.style.opacity = '1';
    focusRing.setAttribute('cx', nearestPt.x.toFixed(1));
    focusRing.setAttribute('cy', nearestPt.y.toFixed(1));
    focusRing.setAttribute('stroke', strokeColor);
    focusRing.style.opacity = '1';

    const deltaStr =
      nearestPt.deltaPct === null || Math.abs(nearestPt.deltaPct) < 0.05
        ? ''
        : `${nearestPt.deltaPct > 0 ? '+' : ''}${nearestPt.deltaPct.toFixed(1)}%`;
    const nodes: Node[] = [
      createDomNode('div', 'tip-title', formatQuotaTrendDateTime(nearestPt.at, tz)),
      createDomNode('strong', '', w(`剩余 ${nearestPt.pct.toFixed(1)}%`, `${nearestPt.pct.toFixed(1)}% left`)),
    ];
    if (deltaStr) {
      nodes.push(createDomNode('div', 'muted', w(`较上一采样 ${deltaStr}`, `${deltaStr} vs prior sample`)));
    }
    tooltip.showNodes(circleRef.c, nodes);
  };

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || activePans.get(host)) return;
    clearHover();

    const downClientX = e.clientX;
    const downClientY = e.clientY;
    const downSvgX = clientToPlotX(e.clientX);

    if (!geo.isZoomed) {
      // 未放大状态：纯点击聚焦节点/点击位置附近区域，不拦截移动
      const finishFocus = (ev?: PointerEvent): void => {
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        if (!ev) return;
        if (Math.hypot(ev.clientX - downClientX, ev.clientY - downClientY) >= 6) return;

        const nearestPt = findNearestQuotaTrendPoint(geo.points, downSvgX, 44);
        const fDist = fSeg && forecastDot ? Math.abs(fSeg.x2 - downSvgX) : Infinity;
        const ptDist = nearestPt ? Math.abs(nearestPt.x - downSvgX) : Infinity;
        const clickRatio = (downSvgX - geo.padL) / geo.plotW;
        const fallbackTs = geo.viewStartAt + Math.max(0, Math.min(1, clickRatio)) * (geo.viewEndAt - geo.viewStartAt);
        const targetAt =
          fSeg && forecastDot && fDist <= 44 && fDist < ptDist
            ? fSeg.endAt
            : nearestPt
              ? nearestPt.at
              : fallbackTs;

        const nextView = focusQuotaTrendView(cycle.startAt, cycle.endAt, targetAt);
        if (!nextView) return;
        state.quotaTrendViewStart = nextView.startAt;
        state.quotaTrendViewEnd = nextView.endAt;
        renderQuotaTrend(ctx, tooltip);
      };
      const onUp = (ev: PointerEvent): void => finishFocus(ev);
      const onCancel = (): void => finishFocus();
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      return;
    }

    // 已放大状态：左键按住横向拖拽平移（长图浏览）
    const svgRect = svg.getBoundingClientRect();
    if (!svgRect.width) return;
    e.preventDefault();
    const panSession: ActivePanSession = {
      cycleStartAt: cycle.startAt,
      cycleEndAt: cycle.endAt,
      downClientX,
      rectWidth: svgRect.width,
      plotW: geo.plotW,
      svgWidth: geo.width,
      downViewStart: geo.viewStartAt,
      downViewEnd: geo.viewEndAt,
      moved: false,
    };
    activePans.set(host, panSession);
    overlay.classList.add('is-dragging');

    let panRaf: number | null = null;
    let latestClientX = downClientX;
    const flushPan = (): void => {
      panRaf = null;
      const cur = activePans.get(host);
      if (!cur || state.disposed) return;
      const dxSvg = ((latestClientX - cur.downClientX) / cur.rectWidth) * cur.svgWidth;
      const viewSpan = Math.max(1, cur.downViewEnd - cur.downViewStart);
      const deltaMs = -(dxSvg / cur.plotW) * viewSpan;
      const nextView = panQuotaTrendView(
        cur.cycleStartAt,
        cur.cycleEndAt,
        cur.downViewStart,
        cur.downViewEnd,
        deltaMs,
      );
      if (nextView) {
        state.quotaTrendViewStart = nextView.startAt;
        state.quotaTrendViewEnd = nextView.endAt;
        renderQuotaTrend(ctx, tooltip);
      }
    };

    const onPanMove = (ev: PointerEvent): void => {
      const cur = activePans.get(host);
      if (!cur) return;
      if (Math.abs(ev.clientX - cur.downClientX) >= 3) cur.moved = true;
      latestClientX = ev.clientX;
      if (cur.moved && panRaf === null) panRaf = requestAnimationFrame(flushPan);
    };

    const endPan = (): void => {
      window.removeEventListener('pointermove', onPanMove);
      window.removeEventListener('pointerup', endPan);
      window.removeEventListener('pointercancel', endPan);
      if (panRaf !== null) {
        cancelAnimationFrame(panRaf);
        panRaf = null;
        if (activePans.get(host)?.moved) flushPan();
      }
      activePans.delete(host);
      host.querySelector('.quota-trend-overlay')?.classList.remove('is-dragging');
    };

    window.addEventListener('pointermove', onPanMove);
    window.addEventListener('pointerup', endPan);
    window.addEventListener('pointercancel', endPan);
  });

  overlay.addEventListener('pointermove', (e) => {
    if (activePans.get(host)) return;
    snapHoverAt(clientToPlotX(e.clientX));
  });

  overlay.addEventListener('pointerleave', () => {
    if (activePans.get(host)) return;
    clearHover();
  });

  overlay.addEventListener(
    'wheel',
    (e) => {
      // 未放大时彻底不拦截滚轮，保证正常上下滚页面顺滑；仅在聚焦放大态下直接滚轮缩放
      if (!geo.isZoomed) return;
      e.preventDefault();
      e.stopPropagation();
      clearHover();
      const svgX = clientToPlotX(e.clientX);
      const anchorRatio = (svgX - geo.padL) / geo.plotW;
      const factor = e.deltaY < 0 ? 0.72 : 1.38;
      const nextView = zoomQuotaTrendView(
        cycle.startAt,
        cycle.endAt,
        geo.viewStartAt,
        geo.viewEndAt,
        anchorRatio,
        factor,
      );
      state.quotaTrendViewStart = nextView ? nextView.startAt : null;
      state.quotaTrendViewEnd = nextView ? nextView.endAt : null;
      renderQuotaTrend(ctx, tooltip);
    },
    { passive: false },
  );

  overlay.addEventListener('dblclick', (e) => {
    if (!geo.isZoomed) return;
    e.preventDefault();
    clearHover();
    state.quotaTrendViewStart = null;
    state.quotaTrendViewEnd = null;
    renderQuotaTrend(ctx, tooltip);
  });

  if (legendEl) {
    const hintText = geo.isZoomed
      ? `${formatQuotaTrendDateTime(geo.viewStartAt, tz)} – ${formatQuotaTrendDateTime(geo.viewEndAt, tz)} · ${w('左键拖动平移 · 滚轮缩放 · 双击还原', 'Drag to pan · Wheel to zoom · Double-click to reset')}`
      : w('点击节点聚焦放大', 'Click any point to focus & zoom');
    const hintEl = createDomNode('span', 'quota-trend-hint', hintText);
    const swatchesEl = createDomNode('span', 'quota-trend-swatches');
    if (fSeg) {
      const addLegendItem = (swatchClass: string, label: string, color: string): void => {
        const item = createDomNode('span', 'quota-legend-item');
        const sw = createDomNode('i', `quota-legend-swatch ${swatchClass}`);
        sw.style.setProperty('--swatch-color', color);
        item.append(sw, document.createTextNode(label));
        swatchesEl.append(item);
      };
      addLegendItem('is-solid', w('剩余额度', 'Remaining quota'), strokeColor);
      addLegendItem('is-dashed', w('线性预测', 'Forecast'), toneCssVar(fSeg.tone));
    }
    legendEl.hidden = false;
    legendEl.replaceChildren(hintEl, swatchesEl);
  }

  if (geo.points.length === 1) {
    host.replaceChildren(
      svg,
      createDomNode(
        'div',
        'quota-trend-note',
        w('已记录 1 个本地缓存点，额度变动后将自动连成折线', '1 cached sample recorded; line connects as quota changes'),
      ),
    );
  } else {
    host.replaceChildren(svg);
  }

  // 初次冷打开弹窗时 clientWidth 可能尚未测量完成，下一帧按真实宽度对齐一次避免圆点横向比例失真
  if (svgWidth === 640) {
    requestAnimationFrame(() => {
      if (state.disposed || state.tab !== 'details' || !state.quotaTrendExpanded || activePans.get(host)) return;
      const nextMeasured = Math.round(host.clientWidth || 0);
      if (nextMeasured >= 320 && nextMeasured !== svgWidth) {
        renderQuotaTrend(ctx, tooltip);
      }
    });
  }
}
