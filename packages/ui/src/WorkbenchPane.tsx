import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n';
import { remember } from './prefs';
import { CHAT_MIN, paneMin, resizedWidth, type Pane } from './workbench';

// 两条分隔线共用交互，宽度各记各的。拖动只更新这一层，不重画列表或对话内容。
export function WorkbenchPane({ pane, split, children }: { pane: Pane; split: boolean; children: ReactNode }) {
  const list = pane === 'list';
  const Tag = list ? 'div' : 'aside';
  const key = list ? 'desk.listWidth' : 'task.panelWidth';
  const label = t(list ? 'desk.listResize' : 'task.panelResize');
  const [preferred, setPreferred] = useState(() => Number(remember.get(key)) || undefined);
  const [drag, setDrag] = useState<{ id: number; x: number; start: number; width: number } | null>(null);
  const handle = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const separator = handle.current;
    if (!separator) {
      setDrag(null);
      return;
    }
    const box = separator.parentElement;
    const container = box?.parentElement;
    if (!box || !container) return;
    // 窗口、侧栏和默认宽度都可能变化。读屏值跟随实际尺寸，不必为此重新渲染。
    const measure = () => {
      if (!box.offsetWidth) return;
      separator.setAttribute('aria-valuenow', String(box.offsetWidth));
      separator.setAttribute('aria-valuemax', String(container.clientWidth - CHAT_MIN));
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
    width: drag?.width ?? preferred ?? (list ? 'var(--pane)' : 370),
    minWidth: paneMin[pane], maxWidth: `calc(100% - ${CHAT_MIN}px)`,
  } : undefined;
  return (
    <Tag data-detail-panel={list ? undefined : true} aria-label={list ? undefined : t('task.panel')} style={style}
      className={`relative flex min-h-0 min-w-0 flex-col bg-queue ${list ? 'desk-list' : ''} ${split ? `shrink-0 border-line ${list ? 'border-r' : 'border-l'}` : 'flex-1'}`}>
      {split && <div
        ref={handle} role="separator" aria-orientation="vertical" aria-label={label} title={t('desk.resizeHint')}
        aria-valuemin={paneMin[pane]} tabIndex={0}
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
          const available = e.currentTarget.parentElement!.parentElement!.clientWidth;
          const width = resizedWidth(pane, drag.start, e.clientX - drag.x, available);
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
          save(resizedWidth(pane, box.offsetWidth, e.key === 'ArrowLeft' ? -24 : 24, box.parentElement!.clientWidth));
        }}
      />}
      {children}
    </Tag>
  );
}
