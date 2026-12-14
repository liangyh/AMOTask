#!/usr/bin/env node
// 测试用的假 Codex：说和 `codex app-server` 一样的 JSON-RPC，按剧本走，不调用任何模型。
// 收到的每一条消息都追加写进环境变量 FAKE_CODEX_LOG 指定的文件（一行一条），测试拿它检查适配器发了什么。
//
// 剧本按需求里的字决定：
// - 默认：说一句 → 请求批准运行 npm test → 新建 AMOTASK_CODEX.md 并请求批准 → 说做完了
// - 带「提问」：先向人提一个选项题
// - 带「等插话」：说一句后停下来，等插话进来再收尾
// - 带「失败」：这一轮直接失败
// 另外：FAKE_CODEX_LOGIN=none 时 `login status` 报没登录；thread/resume 的 threadId 是 missing 时报找不到。

import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('codex-cli 9.9.9');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  if (process.env.FAKE_CODEX_LOGIN === 'none') {
    console.error('Not logged in');
    process.exit(1);
  }
  console.error('Logged in using ChatGPT');
  process.exit(0);
}
if (args[0] !== 'app-server') process.exit(2);

const log = (m) => process.env.FAKE_CODEX_LOG && appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify(m)}\n`);
const send = (m) => process.stdout.write(`${JSON.stringify(m)}\n`);
// 退出时记一笔：测试用它确认适配器关会话时等到了进程退出
process.on('exit', () => log({ exited: true }));
const notify = (method, params) => send({ method, params });

let nextId = 1000;
const waiting = new Map(); // 我们发出去的请求 id → resolve
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

let threadId = '';
let cwd = process.cwd();
let turn = null; // { id, interrupted, steer: resolve }
let turns = 0;
let items = 0;
const tick = () => new Promise((r) => setTimeout(r, 5));

const say = async (text) => {
  const id = `msg_${++items}`;
  notify('item/started', { threadId, turnId: turn.id, item: { type: 'agentMessage', id, text: '' } });
  for (const part of text.match(/.{1,4}/gs) ?? []) notify('item/agentMessage/delta', { threadId, turnId: turn.id, itemId: id, delta: part });
  notify('item/completed', { threadId, turnId: turn.id, item: { type: 'agentMessage', id, text } });
};

const complete = (status, error = null) => {
  if (!turn) return;
  notify('turn/completed', { threadId, turn: { id: turn.id, status, error: error ? { message: error } : null, items: [] } });
  turn = null;
};

// 等人答复；这一轮被中断了就返回 null
const pendingAsk = async (method, params) => {
  const r = await Promise.race([ask(method, params), new Promise((res) => (turn.abort = () => res(null)))]);
  return turn && !turn.interrupted ? r : null;
};

async function play(prompt) {
  const t = turn;
  await tick();
  notify('turn/started', { threadId, turn: { id: t.id, status: 'inProgress', items: [] } });
  if (prompt.includes('失败')) return complete('failed', '额度用完了');
  await say('收到，我先看一下。');

  if (prompt.includes('等插话')) {
    // 插话可能在这之前就到了
    const text = t.steered ?? (await new Promise((res) => (t.steer = res)));
    await say(`收到插话：${text}`);
    return complete('completed');
  }

  if (prompt.includes('提问')) {
    const r = await pendingAsk('item/tool/requestUserInput', {
      threadId, turnId: t.id, itemId: 'ask_1', isBlocking: true, autoResolutionMs: null,
      questions: [{ id: 'scope', header: '范围', question: '429 要不要也重试？', isOther: true, isSecret: false, options: [{ label: '不重试', description: '只重试 5xx' }, { label: '也重试', description: '' }] }],
    });
    if (!r) return;
    await say(`按「${r.answers?.scope?.answers?.join('、') ?? '没回答'}」来做。`);
  }

  // 运行命令，先要批准
  const cmd = { type: 'commandExecution', id: `cmd_${++items}`, command: "/bin/zsh -lc 'npm test'", cwd, processId: null, source: 'agent', status: 'inProgress', commandActions: [{ type: 'unknown', command: 'npm test' }], aggregatedOutput: null, exitCode: null, durationMs: null };
  notify('item/started', { threadId, turnId: t.id, item: cmd });
  const c = await pendingAsk('item/commandExecution/requestApproval', { kind: 'command', threadId, turnId: t.id, itemId: cmd.id, startedAtMs: Date.now(), environmentId: null, reason: '跑一下测试', command: "/bin/zsh -lc 'npm test'", cwd, commandActions: cmd.commandActions });
  if (!c) return;
  const ran = c.decision === 'accept' || c.decision === 'acceptForSession';
  notify('item/completed', { threadId, turnId: t.id, item: { ...cmd, status: ran ? 'completed' : 'declined', exitCode: ran ? 0 : null } });
  // 被拒绝后给一点时间，让适配器把拒绝理由作为插话送进来
  if (!ran) await new Promise((r) => setTimeout(r, 50));

  // 新建文件，先要批准
  const path = join(cwd, 'AMOTASK_CODEX.md');
  const fc = { type: 'fileChange', id: `fc_${++items}`, changes: [{ path, kind: { type: 'add' }, diff: '- 由 Codex 写的一行\n' }], status: 'inProgress' };
  notify('item/started', { threadId, turnId: t.id, item: fc });
  const f = await pendingAsk('item/fileChange/requestApproval', { threadId, turnId: t.id, itemId: fc.id, startedAtMs: Date.now(), reason: null, grantRoot: null });
  if (!f) return;
  const ok = f.decision === 'accept' || f.decision === 'acceptForSession';
  if (ok) writeFileSync(path, '- 由 Codex 写的一行\n');
  notify('item/completed', { threadId, turnId: t.id, item: { ...fc, status: ok ? 'completed' : 'declined' } });
  await say(ok ? '做完了。' : '没有改文件。');
  complete('completed');
}

const textOf = (input) => (input ?? []).filter((i) => i.type === 'text').map((i) => i.text).join('\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  log(m);
  // 对我们发出的请求的答复
  if (m.id !== undefined && !m.method) {
    const resolve = waiting.get(m.id);
    waiting.delete(m.id);
    resolve?.(m.result);
    return;
  }
  const reply = (result) => send({ id: m.id, result });
  const fail = (message) => send({ id: m.id, error: { code: -32000, message } });
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize':
      return reply({ userAgent: 'fake', codexHome: '/tmp/fake', platformFamily: 'unix', platformOs: 'macos' });
    case 'initialized':
      return;
    case 'model/list':
      return reply({
        data: [
          { id: 'gpt-a', model: 'gpt-a', displayName: 'GPT A', description: '快', hidden: false, isDefault: true },
          { id: 'gpt-b', model: 'gpt-b', displayName: 'GPT B', description: '强', hidden: false, isDefault: false },
          { id: 'gpt-hidden', model: 'gpt-hidden', displayName: '藏起来的', description: '', hidden: true, isDefault: false },
        ],
        nextCursor: null,
      });
    case 'config/read':
      return reply({ config: { model: 'gpt-b', model_reasoning_effort: 'medium' }, origins: {}, layers: null });
    case 'thread/start':
      threadId = 'thr_1';
      cwd = p.cwd ?? cwd;
      notify('thread/started', { thread: { id: threadId } });
      return reply({ thread: { id: threadId }, model: p.model ?? 'gpt-test', cwd });
    case 'thread/resume':
      if (p.threadId === 'missing') return fail('no rollout found for thread id missing');
      threadId = p.threadId;
      cwd = p.cwd ?? cwd;
      return reply({ thread: { id: threadId }, model: p.model ?? 'gpt-test', cwd });
    case 'turn/start': {
      if (turn) return fail('已经有一轮在进行');
      turn = { id: `turn_${++turns}`, interrupted: false };
      reply({ turn: { id: turn.id, status: 'inProgress', items: [], error: null } });
      void play(textOf(p.input));
      return;
    }
    case 'turn/steer':
      if (!turn || p.expectedTurnId !== turn.id) return fail('没有正在进行的这一轮');
      reply({ turnId: turn.id });
      if (turn.steer) turn.steer(textOf(p.input));
      else turn.steered = textOf(p.input);
      return;
    case 'turn/interrupt': {
      if (!turn) return fail('没有正在进行的一轮');
      reply({});
      turn.interrupted = true;
      // 还在等的请求不再需要答复
      for (const id of waiting.keys()) notify('serverRequest/resolved', { threadId, requestId: id });
      waiting.clear();
      turn.abort?.();
      complete('interrupted');
      return;
    }
    default:
      if (m.id !== undefined) fail(`假 Codex 不认识 ${m.method}`);
  }
});
