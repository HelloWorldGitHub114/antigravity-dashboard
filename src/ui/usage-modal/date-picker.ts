import type { UsageDayIndex } from './aggregator.ts';
import { createDomNode } from './dom-shell.ts';
import type { UsageDomContext } from './types.ts';

export interface RangeDatePickerController {
  syncTrigger(): void;
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
  dispose(): void;
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ZH_WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EN_WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseYm(ym: string): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) };
  }
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

function formatYm(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

function shiftYm(ym: string, deltaMonths: number): string {
  const { year, month } = parseYm(ym);
  const d = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return formatYm(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/**
 * 为用量详情页的日期范围标签提供点击弹出的日历（天视图）与月份网格（周视图）快捷跳转。
 */
export function createRangeDatePicker(
  ctx: UsageDomContext,
  dayIndex: UsageDayIndex,
  onPickAnchor: (anchorDate: string) => void,
): RangeDatePickerController {
  const { $, dialog, view, page, state, zh, w } = ctx;
  const trigger = $<HTMLButtonElement>('range-label');
  const menu = $('range-picker-menu');

  let viewYm = '';
  let viewYear = 0;

  const isSupportedPeriod = (): boolean => state.period === 'day' || state.period === 'week';

  const isOpen = (): boolean => Boolean(menu && menu.matches(':popover-open'));

  const close = (restoreFocus = false): void => {
    if (!menu || !trigger) return;
    try {
      if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
        menu.hidePopover();
      }
    } catch {
      // 兼容不支持 Popover API 或已卸载的 DOM 状态
    }
    menu.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && dialog.open) trigger.focus({ preventScroll: true });
  };

  const position = (): void => {
    if (!trigger || !menu || !isOpen()) return;
    const tr = trigger.getBoundingClientRect();
    const bounds = dialog.getBoundingClientRect();
    const mw = menu.offsetWidth || 264;
    const mh = menu.offsetHeight || 260;
    const left = Math.max(
      bounds.left + 12,
      Math.min(bounds.right - mw - 12, tr.left + tr.width / 2 - mw / 2),
    );
    const belowTop = tr.bottom + 8;
    const top =
      belowTop + mh <= bounds.bottom - 12
        ? belowTop
        : Math.max(bounds.top + 12, tr.top - mh - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };

  const buildActiveDateSets = (): { activeDays: Set<string>; activeMonths: Set<string> } => {
    const activeDays = new Set<string>();
    const activeMonths = new Set<string>();
    for (const [date, day] of dayIndex.dayMap.entries()) {
      const total = Object.values(day.models || {}).reduce((acc, row) => acc + (row?.total || 0), 0);
      if (total > 0) {
        activeDays.add(date);
        activeMonths.add(date.slice(0, 7));
      }
    }
    return { activeDays, activeMonths };
  };

  const pickAndClose = (anchorDate: string): void => {
    close(true);
    onPickAnchor(anchorDate);
  };

  const renderMenu = (): void => {
    if (!menu || !state.value) return;
    const today = state.value.today;
    const { activeDays, activeMonths } = buildActiveDateSets();
    const frag = document.createDocumentFragment();

    if (state.period === 'day') {
      const targetYm = viewYm || (state.anchor || today).slice(0, 7);
      viewYm = targetYm;
      const { year, month } = parseYm(targetYm);
      const todayYm = today.slice(0, 7);

      const head = createDomNode('div', 'rp-head');
      const prevBtn = createDomNode('button', 'rp-nav', '‹');
      prevBtn.type = 'button';
      prevBtn.setAttribute('aria-label', w('上个月', 'Previous month'));
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        viewYm = shiftYm(viewYm, -1);
        renderMenu();
        position();
      });

      const title = createDomNode(
        'span',
        'rp-title',
        zh() ? `${year}年${month}月` : `${EN_MONTHS[month - 1]} ${year}`,
      );

      const nextBtn = createDomNode('button', 'rp-nav', '›');
      nextBtn.type = 'button';
      nextBtn.setAttribute('aria-label', w('下个月', 'Next month'));
      nextBtn.disabled = targetYm >= todayYm;
      nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = shiftYm(viewYm, 1);
        if (next <= todayYm) {
          viewYm = next;
          renderMenu();
          position();
        }
      });
      head.append(prevBtn, title, nextBtn);
      frag.append(head);

      const weekdays = createDomNode('div', 'rp-weekdays');
      for (const wd of zh() ? ZH_WEEKDAYS : EN_WEEKDAYS) {
        weekdays.append(createDomNode('span', '', wd));
      }
      frag.append(weekdays);

      const grid = createDomNode('div', 'rp-day-grid');
      const firstDow = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
      for (let i = 0; i < firstDow; i++) {
        grid.append(createDomNode('span', 'rp-pad'));
      }
      const totalDays = daysInMonth(year, month);
      const anchorYm = (state.anchor || today).slice(0, 7);
      const selectedDate = state.selectedBar?.from === state.selectedBar?.to ? state.selectedBar?.from : null;
      for (let d = 1; d <= totalDays; d++) {
        const dateStr = `${targetYm}-${String(d).padStart(2, '0')}`;
        const btn = createDomNode('button', 'rp-day', String(d));
        btn.type = 'button';
        const isFuture = dateStr > today;
        if (isFuture) {
          btn.disabled = true;
          btn.classList.add('is-future');
        }
        if (activeDays.has(dateStr)) btn.classList.add('has-data');
        if (dateStr === today) btn.classList.add('is-today');
        if (dateStr === selectedDate || (!selectedDate && targetYm === anchorYm && dateStr === state.anchor)) {
          btn.classList.add('is-selected');
        }
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          pickAndClose(dateStr);
        });
        grid.append(btn);
      }
      frag.append(grid);
    } else if (state.period === 'week') {
      const todayYear = Number(today.slice(0, 4));
      const todayMonth = Number(today.slice(5, 7));
      const currentYear = viewYear || Number((state.anchor || today).slice(0, 4));
      viewYear = currentYear;

      const head = createDomNode('div', 'rp-head');
      const prevBtn = createDomNode('button', 'rp-nav', '‹');
      prevBtn.type = 'button';
      prevBtn.setAttribute('aria-label', w('上一年', 'Previous year'));
      prevBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        viewYear -= 1;
        renderMenu();
        position();
      });

      const title = createDomNode('span', 'rp-title', zh() ? `${currentYear}年` : String(currentYear));

      const nextBtn = createDomNode('button', 'rp-nav', '›');
      nextBtn.type = 'button';
      nextBtn.setAttribute('aria-label', w('下一年', 'Next year'));
      nextBtn.disabled = currentYear >= todayYear;
      nextBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (viewYear < todayYear) {
          viewYear += 1;
          renderMenu();
          position();
        }
      });
      head.append(prevBtn, title, nextBtn);
      frag.append(head);

      const grid = createDomNode('div', 'rp-month-grid');
      const anchorYm = (state.anchor || today).slice(0, 7);
      for (let m = 1; m <= 12; m++) {
        const ym = formatYm(currentYear, m);
        const btn = createDomNode('button', 'rp-month', zh() ? `${m}月` : EN_MONTHS[m - 1]);
        btn.type = 'button';
        const isFuture = currentYear > todayYear || (currentYear === todayYear && m > todayMonth);
        if (isFuture) {
          btn.disabled = true;
          btn.classList.add('is-future');
        }
        if (activeMonths.has(ym)) btn.classList.add('has-data');
        if (ym === anchorYm) btn.classList.add('is-selected');
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lastDay = `${ym}-${String(daysInMonth(currentYear, m)).padStart(2, '0')}`;
          pickAndClose(lastDay > today ? today : lastDay);
        });
        grid.append(btn);
      }
      frag.append(grid);
    }

    const footer = createDomNode('div', 'rp-footer');
    const latestBtn = createDomNode('button', 'rp-latest', w('回到最新', 'Latest'));
    latestBtn.type = 'button';
    latestBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      pickAndClose(today);
    });
    footer.append(latestBtn);
    frag.append(footer);

    menu.replaceChildren(frag);
  };

  const open = (): void => {
    if (!trigger || !menu || !isSupportedPeriod() || !state.value) return;
    const baseDate = state.anchor || state.value.today;
    viewYm = baseDate.slice(0, 7);
    viewYear = Number(baseDate.slice(0, 4));
    renderMenu();
    menu.hidden = false;
    try {
      if (menu.isConnected && typeof menu.showPopover === 'function' && !menu.matches(':popover-open')) {
        menu.showPopover();
      }
    } catch {
      return;
    }
    trigger.setAttribute('aria-expanded', 'true');
    position();
  };

  const syncTrigger = (): void => {
    if (!trigger) return;
    const interactive = isSupportedPeriod();
    trigger.dataset.interactive = interactive ? 'true' : 'false';
    trigger.setAttribute('aria-disabled', interactive ? 'false' : 'true');
    trigger.title = interactive
      ? state.period === 'day'
        ? w('点击打开日历快速跳转', 'Click to jump by calendar')
        : w('点击选择月份快速跳转', 'Click to jump by month')
      : '';
    if (!interactive && isOpen()) close(false);
  };

  const onTriggerClick = (event: MouseEvent): void => {
    event.stopPropagation();
    if (!isSupportedPeriod()) return;
    if (isOpen()) close(false);
    else open();
  };

  const onDocPointerDown = (event: PointerEvent): void => {
    if (!isOpen() || !trigger || !menu) return;
    const path = event.composedPath();
    if (!path.includes(trigger) && !path.includes(menu)) {
      close(false);
    }
  };

  const onScroll = (): void => close(false);
  const onResize = (): void => {
    if (isOpen()) position();
  };

  trigger?.addEventListener('click', onTriggerClick);
  view.addEventListener('pointerdown', onDocPointerDown as EventListener);
  page.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);

  return {
    syncTrigger,
    close,
    isOpen,
    dispose() {
      trigger?.removeEventListener('click', onTriggerClick);
      view.removeEventListener('pointerdown', onDocPointerDown as EventListener);
      page.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      close(false);
    },
  };
}
