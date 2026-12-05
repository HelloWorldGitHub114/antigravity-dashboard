import { shortEta } from '../../shared/quota-forecast.ts';
import { createDomNode } from './dom-shell.ts';
import { formatQuotaCycleEmptyMessage, formatQuotaCycleRange } from './quota-cycle.ts';
import {
  buildQuotaTrendGeometry,
  classifyQuotaTone,
  formatQuotaTrendDateTime,
  type QuotaTrendTone,
} from './quota-trend-helpers.ts';
import type { TooltipController } from './tooltip.ts';
import type { UsageDomContext } from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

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

/**
 * 在「用量详情」中渲染基于本地被动缓存的可折叠剩余额度趋势与线性预测卡片。
 */
export function renderQuotaTrend(ctx: UsageDomContext, tooltip: TooltipController): void {
  const { $, view, text, state, w } = ctx;
  const section = $('quota-trend-section');
  const toggleBtn = $<HTMLButtonElement>('quota-trend-toggle');
  const contentEl = $('quota-trend-content');
  const controlsEl = $('quota-trend-controls');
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
  const geo = snap?.cycle
    ? buildQuotaTrendGeometry({
        cycle: snap.cycle,
        points: rawPoints,
        timeZone: tz,
      })
    : null;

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

  const strokeColor = toneCssVar(geo.tone);
  const svg = svgEl('svg', {
    viewBox: `0 0 ${geo.width} ${geo.height}`,
    width: '100%',
    height: geo.height,
    preserveAspectRatio: 'none',
  });
  svg.style.overflow = 'visible';

  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'quota-trend-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.append(
    svgEl('stop', { offset: '0%', 'stop-color': strokeColor, 'stop-opacity': '0.26' }),
    svgEl('stop', { offset: '100%', 'stop-color': strokeColor, 'stop-opacity': '0.02' }),
  );
  defs.append(grad);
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

  // 当前时刻参考虚线与标注
  if (geo.nowX !== null) {
    svg.append(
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

  if (geo.areaD && geo.pathD) {
    svg.append(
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

  // 线性外推预测虚线与终点圆点
  const fSeg = geo.forecastSegment;
  let forecastDot: SVGCircleElement | null = null;
  if (fSeg) {
    const segColor = toneCssVar(fSeg.tone);
    svg.append(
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
    forecastDot = svgEl('circle', {
      class: 'quota-trend-forecast-dot',
      cx: fSeg.x2.toFixed(1),
      cy: fSeg.y2.toFixed(1),
      r: '3.6',
      fill: 'var(--pulse-background)',
      stroke: segColor,
      'stroke-width': '2',
    });
    svg.append(forecastDot);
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

  const circles = geo.points.map((pt, idx) => {
    const isEdge = idx === 0 || idx === geo.points.length - 1;
    const baseR = geo.points.length === 1 ? '4' : isEdge ? '3' : '2.2';
    const c = svgEl('circle', {
      class: 'hourly-pt',
      cx: pt.x.toFixed(1),
      cy: pt.y.toFixed(1),
      r: baseR,
      fill: strokeColor,
      'fill-opacity': isEdge ? '1' : '0.85',
    });
    svg.append(c);
    return { c, baseR };
  });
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

  geo.points.forEach((pt, idx) => {
    const leftEdge = idx === 0 ? geo.padL : (geo.points[idx - 1].x + pt.x) / 2;
    const rightEdge =
      idx === geo.points.length - 1
        ? fSeg && fSeg.x2 - pt.x >= 6
          ? Math.max(pt.x + 8, Math.min(geo.padL + geo.plotW, (pt.x + fSeg.x2) / 2))
          : geo.padL + geo.plotW
        : (pt.x + geo.points[idx + 1].x) / 2;
    const hitW = Math.max(10, rightEdge - leftEdge);
    const hitX = Math.max(geo.padL, Math.min(geo.padL + geo.plotW - hitW, leftEdge));
    const hit = svgEl('rect', {
      x: hitX.toFixed(1),
      y: geo.padT,
      width: hitW.toFixed(1),
      height: geo.plotH,
      fill: 'transparent',
    });
    hit.style.cursor = 'pointer';
    const circle = circles[idx];
    hit.addEventListener('pointerenter', () => {
      crosshair.setAttribute('x1', pt.x.toFixed(1));
      crosshair.setAttribute('x2', pt.x.toFixed(1));
      crosshair.setAttribute('stroke', strokeColor);
      crosshair.style.opacity = '1';
      focusRing.setAttribute('cx', pt.x.toFixed(1));
      focusRing.setAttribute('cy', pt.y.toFixed(1));
      focusRing.setAttribute('stroke', strokeColor);
      focusRing.style.opacity = '1';
      circle.c.setAttribute('r', '4.2');
      const deltaStr =
        pt.deltaPct === null || Math.abs(pt.deltaPct) < 0.05
          ? ''
          : `${pt.deltaPct > 0 ? '+' : ''}${pt.deltaPct.toFixed(1)}%`;
      const nodes: Node[] = [
        createDomNode('div', 'tip-title', formatQuotaTrendDateTime(pt.at, tz)),
        createDomNode('strong', '', w(`剩余 ${pt.pct.toFixed(1)}%`, `${pt.pct.toFixed(1)}% left`)),
      ];
      if (deltaStr) {
        nodes.push(createDomNode('div', 'muted', w(`较上一采样 ${deltaStr}`, `${deltaStr} vs prior sample`)));
      }
      tooltip.showNodes(hit, nodes);
    });
    hit.addEventListener('pointerleave', () => {
      crosshair.style.opacity = '0';
      focusRing.style.opacity = '0';
      circle.c.setAttribute('r', circle.baseR);
      tooltip.hide();
    });
    svg.append(hit);
  });

  if (fSeg && forecastDot && fSeg.x2 - fSeg.x1 >= 6) {
    const segColor = toneCssVar(fSeg.tone);
    const fStart = Math.max(fSeg.x1 + 8, Math.min(fSeg.x2 - 14, (fSeg.x1 + fSeg.x2) / 2));
    const fEnd = Math.min(geo.padL + geo.plotW, Math.max(fStart + 14, fSeg.x2 + 12));
    const fHitW = Math.max(10, fEnd - fStart);
    const fHitX = Math.max(geo.padL, Math.min(geo.padL + geo.plotW - fHitW, fStart));
    const fHit = svgEl('rect', {
      x: fHitX.toFixed(1),
      y: geo.padT,
      width: fHitW.toFixed(1),
      height: geo.plotH,
      fill: 'transparent',
    });
    fHit.style.cursor = 'pointer';
    fHit.addEventListener('pointerenter', () => {
      crosshair.setAttribute('x1', fSeg.x2.toFixed(1));
      crosshair.setAttribute('x2', fSeg.x2.toFixed(1));
      crosshair.setAttribute('stroke', segColor);
      crosshair.style.opacity = '1';
      focusRing.setAttribute('cx', fSeg.x2.toFixed(1));
      focusRing.setAttribute('cy', fSeg.y2.toFixed(1));
      focusRing.setAttribute('stroke', segColor);
      focusRing.style.opacity = '1';
      forecastDot.setAttribute('r', '4.6');
      const nodes: Node[] = fSeg.willExhaust
        ? [
            createDomNode(
              'div',
              'tip-title',
              w(`预计耗尽 · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`, `Projected depletion · ${formatQuotaTrendDateTime(fSeg.endAt, tz)}`),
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
      tooltip.showNodes(fHit, nodes);
    });
    fHit.addEventListener('pointerleave', () => {
      crosshair.style.opacity = '0';
      focusRing.style.opacity = '0';
      forecastDot.setAttribute('r', '3.6');
      tooltip.hide();
    });
    svg.append(fHit);
  }

  if (legendEl && fSeg) {
    const items: HTMLElement[] = [];
    const addLegendItem = (swatchClass: string, label: string, color: string): void => {
      const item = createDomNode('span', 'quota-legend-item');
      const sw = createDomNode('i', `quota-legend-swatch ${swatchClass}`);
      sw.style.setProperty('--swatch-color', color);
      item.append(sw, document.createTextNode(label));
      items.push(item);
    };
    addLegendItem('is-solid', w('剩余额度', 'Remaining quota'), strokeColor);
    addLegendItem('is-dashed', w('线性预测', 'Forecast'), toneCssVar(fSeg.tone));
    legendEl.hidden = false;
    legendEl.replaceChildren(...items);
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
    return;
  }

  host.replaceChildren(svg);
}
