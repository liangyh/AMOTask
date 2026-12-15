import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { TaskStatus } from '@amotask/protocol';
import { isMac } from './host';
import { t, type MsgKey } from './i18n';

// 基础部件，照着设计稿的控件库（docs/design/source/lib.mjs）做。
// 尺寸都走样式变量（index.css）：mac 控件高 28、导航行 28；Windows 控件高 32、导航行 36。

const PATHS = {
  board: <><rect x="2" y="2.5" width="3.5" height="11" rx="1" /><rect x="6.25" y="2.5" width="3.5" height="7.5" rx="1" /><rect x="10.5" y="2.5" width="3.5" height="9.5" rx="1" /></>,
  bell: <><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3L4 11Z" /><path d="M6.5 14h3" /></>,
  monitor: <><rect x="2" y="3" width="12" height="8" rx="1.5" /><path d="M6 13.5h4M8 11v2.5" /></>,
  laptop: <><rect x="3" y="3.5" width="10" height="7" rx="1" /><path d="M1.5 12.5h13" /></>,
  folder: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />,
  branch: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 2.6-3.2 2.4-5.6 3.3" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  search: <><circle cx="7" cy="7" r="4.25" /><path d="m10.2 10.2 3.3 3.3" /></>,
  gear: <><circle cx="8" cy="8" r="2" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" /></>,
  down: <path d="m4 6 4 4 4-4" />,
  right: <path d="m6 4 4 4-4 4" />,
  left: <path d="m10 4-4 4 4 4" />,
  updown: <path d="m5 6 3-3 3 3M5 10l3 3 3-3" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  terminal: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m5 6.5 2 1.5-2 1.5M8.5 10H11" /></>,
  file: <><path d="M4 2.5h5l3 3v8H4v-11Z" /><path d="M9 2.5v3h3" /></>,
  merge: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="9" r="1.5" /><path d="M4.5 5v6M4.5 5c0 3 3 4 5.5 4" /></>,
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5" />,
  up: <path d="M8 13V3M4 7l4-4 4 4" />,
  shield: <path d="M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4L8 2Z" />,
  spark: <path d="M8 2.5 9.3 6.7 13.5 8l-4.2 1.3L8 13.5 6.7 9.3 2.5 8l4.2-1.3L8 2.5Z" />,
  dots: <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2" />,
  question: <><circle cx="8" cy="8" r="5.75" /><path d="M6.2 6.4a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8M8 11.7h.01" /></>,
  comment: <path d="M2.5 4A1.5 1.5 0 0 1 4 2.5h8A1.5 1.5 0 0 1 13.5 4v5.5A1.5 1.5 0 0 1 12 11H7l-3 2.5V11A1.5 1.5 0 0 1 2.5 9.5V4Z" />,
  archive: <><rect x="2.5" y="3" width="11" height="3" rx="1" /><path d="M3.5 6v6.5h9V6M6.5 9h3" /></>,
  pencil: <path d="m3 13 .6-2.6 7.2-7.2a1 1 0 0 1 1.4 0l.6.6a1 1 0 0 1 0 1.4L5.6 12.4 3 13Z" />,
  pr: <><circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="12.5" r="1.5" /><path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H8M9.5 3 8 4.5 9.5 6" /></>,
  clip: <path d="M11.5 7.5 7 12a2.5 2.5 0 0 1-3.5-3.5L8.5 3.5a1.75 1.75 0 0 1 2.5 2.5L6.2 10.8" />,
  info: <><circle cx="8" cy="8" r="5.75" /><path d="M8 7.5v3.5M8 5.2h.01" /></>,
  panel: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="M10 3v10" /></>,
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />,
  people: <><circle cx="6" cy="5.5" r="2.25" /><path d="M2 13c0-2.2 1.8-3.75 4-3.75s4 1.55 4 3.75M10.5 3.6a2.25 2.25 0 0 1 0 4.1M11.8 9.6c1.3.5 2.2 1.7 2.2 3.4" /></>,
};
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {PATHS[name]}
    </svg>
  );
}

// 这台电脑在图标上的样子：mac 是笔记本，Windows 是显示器
export const deviceIcon: IconName = isMac ? 'laptop' : 'monitor';

const LOOK = {
  primary: 'bg-accent text-on-accent border-accent',
  secondary: 'bg-raised text-fg border-line',
  ghost: 'bg-transparent text-fg2 border-transparent hover:text-fg',
  danger: 'bg-transparent text-red border-line',
};

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof LOOK; hint?: string; icon?: IconName; small?: boolean; grow?: boolean };

export function Button({ kind = 'secondary', hint, icon, small, grow, children, className = '', ...rest }: ButtonProps) {
  const size = small ? 'h-[calc(var(--ctrl-h)-4px)] px-2 text-[length:var(--fs2)]' : 'h-[var(--ctrl-h)] px-3';
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctrl border font-medium leading-none disabled:opacity-50 ${size} ${grow ? 'flex-1' : ''} ${LOOK[kind]} ${className}`}
    >
      {icon && <Icon name={icon} size={14} />}
      {children}
      {hint && <span className="text-[length:var(--fs3)] font-normal">{hint}</span>}
    </button>
  );
}

export function IconButton({ icon, label, filled, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; filled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-[var(--ctrl-h)] shrink-0 items-center justify-center rounded-ctrl disabled:opacity-50 ${filled ? 'bg-bubble text-fg3' : 'text-fg2 hover:text-fg'} ${className}`}
    >
      <Icon name={icon} />
    </button>
  );
}

// 下拉控件：样子照设计稿（mac 是上下双箭头的弹出按钮，Windows 是单个向下箭头的组合框），
// 底下是系统原生的 select，弹出的菜单由系统画，键盘和读屏都不用另外处理。
// plain：没有边框和底色、只有字和一个小箭头，用在对话输入框底下那一行。
// options 里的 short：收起来时显示的短名字（菜单里还是显示 label）
export function Popup<V extends string>({ value, options, onChange, label, icon, small, plain, block, mono, disabled, title, className = '' }: {
  value: V; options: { value: V; label: string; group?: string; short?: string }[]; onChange(v: V): void; label: string; icon?: IconName; small?: boolean; plain?: boolean; block?: boolean; mono?: boolean; disabled?: boolean; title?: string; className?: string;
}) {
  const picked = options.find((o) => o.value === value);
  const current = picked?.short ?? picked?.label ?? '';
  const look = plain
    ? 'gap-1 rounded-ctrl px-1.5 text-fg2 hover:bg-sel hover:text-fg focus-within:bg-sel focus-within:text-fg h-[var(--ctrl-h)] text-[length:var(--fs2)]'
    : `justify-between gap-2 rounded-ctrl border border-line bg-raised pl-2.5 ${isMac ? 'pr-1.5' : 'pr-2.5'} ${small ? 'h-[calc(var(--ctrl-h)-4px)] text-[length:var(--fs2)]' : 'h-[var(--ctrl-h)]'}`;
  return (
    <span title={title} className={`relative ${block ? 'flex w-full' : 'inline-flex'} min-w-0 items-center ${look} ${disabled ? 'opacity-50' : ''} ${className}`}>
      <span className="inline-flex min-w-0 items-center gap-1.5">
        {icon && <span className={`flex ${plain ? '' : 'text-fg3'}`}><Icon name={icon} size={14} /></span>}
        <span className={`truncate ${mono ? 'font-mono text-xs' : ''}`}>{current}</span>
      </span>
      <span className="flex text-fg3"><Icon name={plain ? 'down' : isMac ? 'updown' : 'down'} size={plain ? 12 : 14} /></span>
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as V)} className="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default">
        {/* 没分组的在前面，分了组的按组收在后面 */}
        {options.filter((o) => !o.group).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        {[...new Set(options.flatMap((o) => (o.group ? [o.group] : [])))].map((g) => (
          <optgroup key={g} label={g}>{options.filter((o) => o.group === g).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>
        ))}
      </select>
    </span>
  );
}

const TONES = {
  neutral: 'bg-bubble text-fg2',
  amber: 'bg-amber-soft text-amber',
  green: 'bg-green-soft text-green',
  accent: 'bg-accent-soft text-accent-fg',
  red: 'bg-red-soft text-red',
};
export type Tone = keyof typeof TONES;

export function Chip({ tone = 'neutral', icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return (
    <span className={`inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-[10px] px-2 text-[length:var(--fs2)] font-medium leading-none ${TONES[tone]}`}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}

// 分段控件（看板 / 列表这种二选一），照设计稿的 seg()
export function Seg<V extends string>({ value, options, onChange, label }: { value: V; options: { value: V; label: string }[]; onChange(v: V): void; label: string }) {
  return (
    <div role="group" aria-label={label} className="no-drag inline-flex gap-0.5 rounded-[calc(var(--radius-ctrl)+1px)] border border-line bg-field p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-[calc(var(--ctrl-h)-6px)] rounded-[calc(var(--radius-ctrl)-1px)] px-2.5 text-[length:var(--fs2)] font-medium ${value === o.value ? 'bg-raised text-fg' : 'text-fg2 hover:text-fg'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// 实心点和空心圈
export function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${className}`} />;
}
export function Ring({ className = 'border-fg3' }: { className?: string }) {
  return <span aria-hidden="true" className={`box-border size-2 shrink-0 rounded-full border-[1.5px] ${className}`} />;
}

export function Mono({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-xs ${className}`}>{children}</span>;
}

// 任务状态：标签（任务页头部）和带点的一行字（卡片）用的颜色
export const STATUS: Record<TaskStatus, { label: MsgKey; tone: Tone; mark: 'ring' | 'dot'; dot: string; text: string }> = {
  backlog: { label: 'status.backlog', tone: 'neutral', mark: 'ring', dot: 'border-fg3', text: 'text-fg3' },
  queued: { label: 'status.queued', tone: 'neutral', mark: 'ring', dot: 'border-fg3', text: 'text-fg3' },
  preparing: { label: 'status.preparing', tone: 'accent', mark: 'dot', dot: 'bg-accent-fg', text: 'text-accent-fg' },
  running: { label: 'status.running', tone: 'accent', mark: 'dot', dot: 'bg-accent-fg', text: 'text-accent-fg' },
  needs_input: { label: 'status.needs_input', tone: 'amber', mark: 'dot', dot: 'bg-amber', text: 'text-amber' },
  in_review: { label: 'status.in_review', tone: 'accent', mark: 'dot', dot: 'bg-fg2', text: 'text-fg2' },
  finishing: { label: 'status.finishing', tone: 'accent', mark: 'dot', dot: 'bg-fg2', text: 'text-fg2' },
  done: { label: 'status.done', tone: 'green', mark: 'dot', dot: 'bg-green-dot', text: 'text-green' },
  failed: { label: 'status.failed', tone: 'red', mark: 'dot', dot: 'bg-red', text: 'text-red' },
  cancelled: { label: 'status.cancelled', tone: 'neutral', mark: 'ring', dot: 'border-fg3', text: 'text-fg3' },
};

export function StatusLine({ status, children }: { status: TaskStatus; children?: ReactNode }) {
  const s = STATUS[status];
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${s.text}`}>
      {s.mark === 'ring' ? <Ring className={s.dot} /> : <Dot className={s.dot} />}
      <span className="truncate">{children ?? t(s.label)}</span>
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-dashed border-line px-3 py-4 text-center text-[length:var(--fs2)] text-fg3">{children}</div>;
}

// 「更多操作」菜单：点按钮弹出，点外面或按 Esc 收起
export interface MenuItem { label: string; onSelect(): void; danger?: boolean; disabled?: boolean; icon?: IconName }
export function Menu({ items, label }: { items: (MenuItem | 'sep')[]; label: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <IconButton icon="dots" label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} />
      {open && (
        <div role="menu" className="absolute right-0 top-[calc(100%+4px)] z-20 flex min-w-[200px] flex-col rounded-[8px] border border-line bg-raised p-1 shadow-dialog">
          {items.map((it, i) =>
            it === 'sep' ? (
              <div key={i} className="my-1 h-px bg-line" />
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.onSelect();
                }}
                className={`flex h-[var(--ctrl-h)] items-center gap-2 rounded-[5px] px-2 text-left disabled:opacity-45 enabled:hover:bg-sel ${it.danger ? 'text-red' : 'text-fg'}`}
              >
                {it.icon && <span className={`flex ${it.danger ? '' : 'text-fg3'}`}><Icon name={it.icon} size={14} /></span>}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

// 盖在窗口上的对话框，照设计稿：mac 圆角 12、标题 15；Windows 圆角 8、标题 20、按钮区有底色
export function Dialog({ id, title, head, children, footer, width = 600, onClose, role = 'dialog' }: {
  id: string; title: ReactNode; head?: ReactNode; children: ReactNode; footer: ReactNode; width?: number; onClose(): void; role?: 'dialog' | 'alertdialog';
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-scrim p-6" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div role={role} aria-modal="true" aria-labelledby={id} style={{ width }} className={`relative box-border max-w-full overflow-hidden rounded-dialog border border-line shadow-dialog ${isMac ? 'bg-surface' : 'bg-window'}`}>
        <div className={`flex flex-col gap-4 ${isMac ? 'px-5 pb-4 pt-[18px]' : 'px-6 pb-5 pt-6'}`}>
          <div className="flex items-center justify-between gap-3">
            <h1 id={id} className={`m-0 font-semibold ${isMac ? 'text-[15px]' : 'text-[20px] leading-7'}`}>{title}</h1>
            {head}
          </div>
          {children}
        </div>
        <div className={`flex flex-wrap items-center gap-2 border-t border-line ${isMac ? 'px-5 pb-4 pt-3' : 'bg-chrome px-6 py-4'}`}>{footer}</div>
      </div>
    </div>
  );
}

// 对话框按钮的顺序跟平台走：mac 主按钮在最右，Windows 主按钮在左、取消在右
export const order = (primary: ReactNode, cancel: ReactNode) => (isMac ? <>{cancel}{primary}</> : <>{primary}{cancel}</>);

// 每分钟刷新一次，用来显示「进行中 · 12 分钟」这类跟着时间走的字
export function useMinuteTick(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
