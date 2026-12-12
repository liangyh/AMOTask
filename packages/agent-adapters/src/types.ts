import type { Answer, Question } from '@amotask/protocol';

// 所有 agent 都接到这个接口后面，见 docs/architecture.md §5.5。
// session 模块只认这里的归一化事件，不知道背后是 Claude、Codex 还是别的。
// 接一种新的 agent：实现 AgentAdapter，在 Host 里登记，其他地方不用动。

export interface AgentAvailability {
  installed: boolean;
  version?: string;
  detail?: string;
}

// 各家 agent 能做的事不一样。适配器声明自己支持什么，界面按声明显示功能，不假设都有。
export interface AgentCapabilities {
  needsProject: boolean; // 要在一个项目目录里才能干活
  questions: boolean; // 会向人提问（选项题）
  resume: boolean; // Host 重启后能接着原来的会话
  steer: boolean; // 干活途中能插话
}

export interface StartOptions {
  prompt: string;
  cwd?: string; // 任务的工作目录
  resume?: string; // agent 自己的会话 id，恢复时用
}

// ref 是 agent 这一侧给消息、工具调用、审批、提问起的编号，同一个 ref 的后续事件是对它的更新
export type AgentEvent =
  | { type: 'session'; sessionRef: string } // agent 报出自己的会话 id
  | { type: 'message'; ref: string; text: string; done: boolean }
  | { type: 'tool'; ref: string; verb: string; target: string; meta?: string; state: 'running' | 'ok' | 'error' }
  // always：这个 agent 支持「本次会话内总是允许」时给，说明会放行什么
  | { type: 'approval'; ref: string; title: string; command: string; tool?: string; detail?: string; always?: string }
  | { type: 'question'; ref: string; questions: Question[] }
  | { type: 'cancelled'; ref: string } // 一个审批或提问不再需要回答了（比如被中断）
  | { type: 'notice'; text: string }
  | { type: 'turn'; outcome: 'done' | 'interrupted' | 'failed'; error?: string };

export interface AgentSession {
  readonly events: AsyncIterable<AgentEvent>;
  send(text: string): Promise<void>;
  respond(ref: string, decision: 'approve' | 'deny', opts?: { note?: string; always?: boolean }): Promise<void>;
  answer(ref: string, answers: Answer[] | null): Promise<void>; // null 表示不回答
  interrupt(): Promise<void>;
  dispose(): Promise<void>;
}

export interface AgentAdapter {
  readonly id: string;
  readonly label: string;
  readonly capabilities: AgentCapabilities;
  probe(): Promise<AgentAvailability>;
  start(opts: StartOptions): Promise<AgentSession>;
}

// 把回调式的产出变成 AsyncIterable 的小队列
export class EventQueue<T> implements AsyncIterable<T> {
  private readonly items: T[] = [];
  private readonly waiters: ((r: IteratorResult<T>) => void)[] = [];
  private ended = false;

  push(item: T): void {
    if (this.ended) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }

  end(): void {
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
    };
  }
}
