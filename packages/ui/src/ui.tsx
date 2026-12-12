import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { TaskStatus } from '@amotask/protocol';

// 几个基础部件。尺寸按平台走：mac 控件高 28，Windows 高 32（见设计稿的「双平台规则」）。

const PATHS = {
  board: <><rect x="2" y="2.5" width="3.5" height="11" rx="1" /><rect x="6.25" y="2.5" width="3.5" height="7.5" rx="1" /><rect x="10.5" y="2.5" width="3.5" height="9.5" rx="1" /></>,
  plus: <path d="M8 3v10M3 8h10" />,
  left: <path d="m10 4-4 4 4 4" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  file: <><path d="M4 2.5h5l3 3v8H4v-11Z" /><path d="M9 2.5v3h3" /></>,
  shield: <path d="M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4L8 2Z" />,
  spark: <path d="M8 2.5 9.3 6.7 13.5 8l-4.2 1.3L8 13.5 6.7 9.3 2.5 8l4.2-1.3L8 2.5Z" />,
  up: <path d="M8 13V3M4 7l4-4 4 4" />,
  folder: <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />,
  sliders: <><path d="M3 5h5M11.5 5H13M3 11h1M7 11h6" /><circle cx="9.75" cy="5" r="1.75" /><circle cx="5.5" cy="11" r="1.75" /></>,
  archive: <><rect x="2.5" y="3" width="11" height="3" rx="1" /><path d="M3.5 6v6.5h9V6M6.5 9h3" /></>,
  branch: <><circle cx="5" cy="4" r="1.5" /><circle cx="5" cy="12" r="1.5" /><circle cx="11" cy="6" r="1.5" /><path d="M5 5.5v5M11 7.5c0 2-2 2.6-6 3" /></>,
  terminal: <><rect x="2" y="3" width="12" height="10" rx="1.5" /><path d="m5 6.5 2 1.5-2 1.5M8.5 10H11" /></>,
  down: <path d="m4 6 4 4 4-4" />,
  right: <path d="m6 4 4 4-4 4" />,
  pencil: <path d="m3 13 .6-2.6 7.2-7.2a1 1 0 0 1 1.4 0l.6.6a1 1 0 0 1 0 1.4L5.6 12.4 3 13Z" />,
  question: <><circle cx="8" cy="8" r="5.75" /><path d="M6.2 6.4a1.9 1.9 0 0 1 3.7.5c0 1.3-1.9 1.6-1.9 2.8M8 11.7h.01" /></>,
};

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {PATHS[name]}
    </svg>
  );
}

const LOOK = {
  primary: 'bg-accent text-on-accent border-accent',
  secondary: 'bg-raised text-fg border-line',
  ghost: 'bg-transparent text-fg2 border-transparent',
};

export function Button({ kind = 'secondary', hint, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: keyof typeof LOOK; hint?: string }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-ctrl border px-3 font-medium leading-none disabled:opacity-50 [[data-platform=win]_&]:h-8 ${LOOK[kind]} ${className}`}
    >
      {children}
      {hint && <span className="text-[11px] font-normal">{hint}</span>}
    </button>
  );
}

export function Dot({ className }: { className: string }) {
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${className}`} />;
}

// 任务状态的中文名、圆点颜色、文字颜色
export const STATUS: Record<TaskStatus, { label: string; dot: string; text: string }> = {
  backlog: { label: '待办', dot: 'border border-fg3', text: 'text-fg3' },
  queued: { label: '排队中', dot: 'border border-fg3', text: 'text-fg3' },
  preparing: { label: '准备中', dot: 'bg-accent-fg', text: 'text-accent-fg' },
  running: { label: '进行中', dot: 'bg-accent-fg', text: 'text-accent-fg' },
  needs_input: { label: '等你处理', dot: 'bg-amber', text: 'text-amber' },
  in_review: { label: '待审阅', dot: 'bg-fg2', text: 'text-fg2' },
  finishing: { label: '收尾中', dot: 'bg-fg2', text: 'text-fg2' },
  done: { label: '完成', dot: 'bg-green-dot', text: 'text-green' },
  failed: { label: '失败', dot: 'bg-red', text: 'text-red' },
  cancelled: { label: '已取消', dot: 'border border-fg3', text: 'text-fg3' },
};

export function StatusLine({ status }: { status: TaskStatus }) {
  const s = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs ${s.text}`}>
      <Dot className={s.dot} />
      {s.label}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-dashed border-line px-3 py-4 text-center text-xs text-fg3">{children}</div>;
}
