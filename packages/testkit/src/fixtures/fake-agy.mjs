#!/usr/bin/env node
// 测试用的假 Antigravity 命令行：`acp` 子命令说和 `agy acp` 一样的 ACP（stdio 上的 JSON-RPC），按剧本走，不调用任何模型。
// 收到的每一条消息都追加写进环境变量 FAKE_AGY_LOG 指定的文件（一行一条），测试拿它检查适配器发了什么。
//
// 剧本按需求里的字决定：
// - 默认：说一句 → 请求批准运行 npm test → 新建 AMOTASK_AGY.md 并请求批准 → 说做完了
// - 带「等中断」：说一句，请求批准后一直等，直到被取消
// - 带「失败」：这一轮直接报错
// 另外：FAKE_AGY_LOGIN=none 时 `login --status` 报没登录、开会话时报 Authentication required；
// FAKE_AGY_STATUS=wrong 时 `login --status` 报没登录，但会话开得起来（真的 agy 1.5.22 上碰到过）；
// FAKE_AGY_ACP=broken 时 `acp` 一启动就退出；
// session/load 的 sessionId 是 missing 时报找不到；FAKE_AGY_NO_MODE=1 时不报模式这个设置项。
// 没有 `models` 子命令：模型列表要从会话的设置项里取，不靠它。

import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('9.9.9');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === '--status') process.exit(process.env.FAKE_AGY_LOGIN === 'none' || process.env.FAKE_AGY_STATUS === 'wrong' ? 1 : 0);
if (args[0] !== 'acp') process.exit(2);
if (process.env.FAKE_AGY_ACP === 'broken') {
  console.error('fatal error: acp server crashed');
  process.exit(3);
}

const log = (m) => process.env.FAKE_AGY_LOG && appendFileSync(process.env.FAKE_AGY_LOG, `${JSON.stringify(m)}\n`);
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
process.on('exit', () => log({ exited: true }));
// 也往 stdout 写一行不是 JSON 的日志：适配器要能忽略
console.log('fake agy acp starting');

let nextId = 1000;
const waiting = new Map();
const ask = (method, params) => new Promise((resolve) => {
  const id = ++nextId;
  waiting.set(id, resolve);
  send({ id, method, params });
});

let sessionId = '';
let sessions = 0;
let cwd = process.cwd();
let turn = null; // { id, cancelled, abort }
const config = () => [
  ...(process.env.FAKE_AGY_NO_MODE ? [] : [{
    id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: state.mode,
    options: [{ value: 'default', name: 'Default' }, { value: 'accept-edits', name: 'Accept edits' }, { value: 'auto', name: 'Auto' }, { value: 'plan', name: 'Plan' }],
  }]),
  {
    id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: state.model,
    options: [{ group: 'gemini', name: 'Gemini', options: [{ value: 'gemini-a', name: 'Gemini A' }, { value: 'gemini-b', name: 'Gemini B' }] }],
  },
  {
    id: 'thought_level', name: 'Thinking level', category: 'thought_level', type: 'select', currentValue: state.thought,
    options: ['None', 'Low', 'Medium', 'High', 'Extra', 'Max'].map((n) => ({ value: n.toLowerCase(), name: n })),
  },
];
// 用户自己的设置：模式是 auto（不设的话审批卡片就不出现）
const state = { mode: 'auto', model: 'gemini-b', thought: 'medium' };

const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } });
const say = (text) => {
  for (const part of text.match(/.{1,4}/gs) ?? []) update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } });
};
const tick = () => new Promise((r) => setTimeout(r, 5));

// 等人答复；这一轮被取消了就返回 null
const permission = async (toolCall) => {
  const r = await Promise.race([
    ask('session/request_permission', {
      sessionId, toolCall,
      options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }],
    }),
    new Promise((res) => (turn.abort = () => res(null))),
  ]);
  return turn.cancelled ? null : r;
};

async function play(prompt) {
  await tick();
  if (prompt.includes('失败')) throw Object.assign(new Error('额度用完了'), { code: -32603 });
  say('收到，我先看一下。');
  update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想一想' } });

  update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run npm test', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } });
  const r1 = await permission({ toolCallId: 't1' });
  if (!r1) return 'cancelled';
  const ok1 = r1.outcome?.optionId === 'yes';
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: ok1 ? 'completed' : 'failed' });
  if (prompt.includes('等中断')) {
    await new Promise((res) => (turn.abort = res));
    return 'cancelled';
  }

  const file = join(cwd, 'AMOTASK_AGY.md');
  const text = '- 由 Antigravity 写的一行\n';
  update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Create AMOTASK_AGY.md', kind: 'edit', status: 'pending', locations: [{ path: file }], content: [{ type: 'diff', path: file, oldText: null, newText: text }] });
  const r2 = await permission({ toolCallId: 't2', title: 'Create AMOTASK_AGY.md' });
  if (!r2) return 'cancelled';
  const ok2 = r2.outcome?.optionId === 'yes';
  if (ok2) writeFileSync(file, text);
  update({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: ok2 ? 'completed' : 'failed' });
  say('做完了。');
  return 'end_turn';
}

const openSession = (p) => {
  cwd = p.cwd;
  if (process.env.FAKE_AGY_LOGIN === 'none') return { error: { code: -32000, message: 'Authentication required' } };
  return null;
};

createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  log(m);
  if (m.id !== undefined && !m.method) {
    const resolve = waiting.get(m.id);
    waiting.delete(m.id);
    resolve?.(m.result);
    return;
  }
  const p = m.params ?? {};
  switch (m.method) {
    case 'initialize':
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {} } }, authMethods: [] } });
    case 'session/new': {
      const err = openSession(p);
      if (err) return send({ id: m.id, ...err });
      sessionId = `ses_${++sessions}`;
      return send({ id: m.id, result: { sessionId, configOptions: config() } });
    }
    case 'session/load': {
      if (p.sessionId === 'missing') return send({ id: m.id, error: { code: -32002, message: 'Session not found: missing' } });
      const err = openSession(p);
      if (err) return send({ id: m.id, ...err });
      sessionId = p.sessionId;
      // 按 ACP 的规定把以前的对话重放一遍
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '以前的需求' } });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '以前的回复' } });
      return send({ id: m.id, result: { configOptions: config() } });
    }
    case 'session/set_config_option': {
      const key = { mode: 'mode', model: 'model', thought_level: 'thought' }[p.configId];
      state[key] = p.value;
      return send({ id: m.id, result: { configOptions: config() } });
    }
    case 'session/prompt': {
      const text = p.prompt.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      turn = { cancelled: false, abort: () => {} };
      try {
        const stopReason = await play(text);
        turn = null;
        return send({ id: m.id, result: { stopReason } });
      } catch (e) {
        turn = null;
        return send({ id: m.id, error: { code: e.code ?? -32603, message: e.message } });
      }
    }
    case 'session/close':
      return send({ id: m.id, result: {} });
    case 'session/cancel':
      if (turn) {
        turn.cancelled = true;
        turn.abort();
      }
      return;
    default:
      if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } });
  }
});
