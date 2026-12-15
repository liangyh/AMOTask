import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { t } from './i18n';
import { remember } from './prefs';
import { CHAT_MIN, keyboardWidth, listFit, paneMax, paneMin, resizedWidth, type TaskTab } from './workbench';

const PANEL_WIDTH = 370;

// 只记录当前工作台已打开面板的布局，不存任务内容。列表行点击时才读页签，拖动不重画列表内容。
type Desk = { panel: { width: number; tab: TaskTab } | null; yielded: boolean };
export const useDesk = create<Desk>(() => ({ panel: null, yielded: false }));

// 面板所在的任务页宽度可能不变，但整个工作台在变；归档任务没有外层工作台。
const deskOf = (box: HTMLElement) => box.closest<HTMLElement>('.desk') ?? box.parentElement!;

type PaneProps = { split: boolean; children: ReactNode } & ({ pane: 'list'; tab?: never } | { pane: 'panel'; tab: TaskTab });

// 两条分隔线共用交互，宽度各记各的。拖动只更新这一层，不重画列表或对话内容。
export function WorkbenchPane({ pane, split, tab, children }: PaneProps) {
  const list = pane === 'list';
  const Tag = list ? 'div' : 'aside';
  const key = list ? 'desk.listWidth' : 'task.panelWidth';
  const label = t(list ? 'desk.listResize' : 'task.panelResize');
  const [preferred, setPreferred] = useState(() => Number(remember.get(key)) || undefined);
  const [drag, setDrag] = useState<{ id: number; x: number; start: number; width: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  // 列表收起来以后也照样量，面板关掉或窗口变宽时才能回来
  const [desk, setDesk] = useState(0);
  const panel = useDesk((s) => (list && split ? s.panel?.width ?? null : null));
  const fit = listFit(desk, panel);
  const reserve = list ? fit.reserve : CHAT_MIN;
  const wanted = drag?.width ?? preferred ?? PANEL_WIDTH;

  // 面板开着就告诉列表自己想要多宽，盖住对话时也算，这时窗口窄、列表本来就要让
  useLayoutEffect(() => {
    if (!list) useDesk.setState({ panel: { width: wanted, tab } });
  }, [list, wanted, tab]);
  useLayoutEffect(() => (list ? undefined : () => useDesk.setState({ panel: null })), [list]);
  useLayoutEffect(() => {
    if (list) useDesk.setState({ yielded: fit.hidden });
  }, [list, fit.hidden]);
  useLayoutEffect(() => (list ? () => useDesk.setState({ yielded: false }) : undefined), [list]);

  useLayoutEffect(() => {
    const separator = handle.current;
    if (!separator) {
      setDrag(null);
      return;
    }
    const box = separator.parentElement!;
    const container = deskOf(box);
    // 当前值跟随实际尺寸；上限还受另一栏影响，随预留空间一起渲染。
    const measure = () => {
      setDesk(container.clientWidth);
      if (!box.offsetWidth) return;
      separator.setAttribute('aria-valuenow', String(box.offsetWidth));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(container);
    measure();
    return () => observer.disconnect();
  }, [split]);

  const save = (width?: number) => {
    setPreferred(width);
    remember.set(key, width === undefined ? '' : String(width));
  };
  // 只限制显示宽度，不拿缩小窗口后的值覆盖偏好。双击后列表重新跟随窗口宽度。
  const style = split ? {
    width: list ? drag?.width ?? preferred ?? 'var(--pane)' : wanted,
    minWidth: paneMin[pane], maxWidth: `calc(100% - ${reserve}px)`,
  } : undefined;
  return (
    <Tag data-detail-panel={list ? undefined : true} data-yield={list && fit.hidden ? true : undefined} aria-label={list ? undefined : t('task.panel')} style={style}
      className={`relative flex min-h-0 min-w-0 flex-col bg-queue ${list ? 'desk-list' : ''} ${split ? `shrink-0 border-line ${list ? 'border-r' : 'border-l'}` : 'flex-1'}`}>
      {split && <div
        ref={handle} role="separator" aria-orientation="vertical" aria-label={label} title={t('desk.resizeHint')}
        aria-valuemin={paneMin[pane]} aria-valuemax={desk ? paneMax(pane, desk, reserve) : undefined} tabIndex={0}
        className={`no-drag pane-divider ${list ? '-right-[5px]' : '-left-[5px]'}`}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          const start = e.currentTarget.parentElement!.offsetWidth;
          setDrag({ id: e.pointerId, x: e.clientX, start, width: start });
        }}
        onPointerMove={(e) => {
          // 丢失捕获后，鼠标仍可能在抓取区内，不能让紧跟着的移动重新开始拖动。
          if (drag?.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const width = resizedWidth(pane, drag.start, e.clientX - drag.x, deskOf(e.currentTarget.parentElement!).clientWidth, reserve);
          if (width !== drag.width) setDrag({ ...drag, width });
        }}
        onPointerUp={(e) => {
          if (drag?.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          if (drag.width !== drag.start) save(drag.width);
          setDrag(null);
        }}
        onLostPointerCapture={(e) => { if (drag?.id === e.pointerId) setDrag(null); }}
        onDoubleClick={() => save()}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const box = e.currentTarget.parentElement!;
          const next = keyboardWidth(pane, box.offsetWidth, e.key, deskOf(box).clientWidth, reserve);
          if (next !== undefined) save(next);
        }}
      />}
      {children}
    </Tag>
  );
}
