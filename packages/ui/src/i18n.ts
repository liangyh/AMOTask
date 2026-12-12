import { Fragment, createElement, type ReactNode } from 'react';
import { zh } from './messages.zh';

// 界面文字都从这里取，组件里不写死文字。简体中文是源头（messages.zh.ts），别的语言照着它翻。
// 现在只有简体中文；以后加英文：新建 messages.en.ts（键和 zh 一样，可以只翻一部分，没翻的会退回中文），
// 在下面 CATALOGS 里登记，再在设置里加「语言」。

export type MsgKey = keyof typeof zh;
export type Locale = 'zh-CN';

const CATALOGS: Record<Locale, Partial<Record<MsgKey, string>>> = { 'zh-CN': zh };

// 以后由设置里的「语言」决定；跟随系统时看 navigator.language
export const locale: Locale = 'zh-CN';

const lookup = (key: MsgKey): string => CATALOGS[locale][key] ?? zh[key];

// 取一条文字，把 {name} 换成给的值
export function t(key: MsgKey, vars?: Record<string, string | number>): string {
  const s = lookup(key);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

// 和 t 一样，但值可以是界面元素（比如把分支名用等宽字体显示在一句话中间）
export function tr(key: MsgKey, vars: Record<string, ReactNode>): ReactNode {
  const parts = lookup(key).split(/(\{\w+\})/);
  return createElement(
    Fragment,
    null,
    ...parts.map((p, i) => {
      const m = /^\{(\w+)\}$/.exec(p);
      return createElement(Fragment, { key: i }, m && m[1]! in vars ? vars[m[1]!] : p);
    }),
  );
}

// 日期和时长按当前语言的习惯写
export const formatDate = (at: number) => new Date(at).toLocaleDateString(locale, { year: 'numeric', month: 'numeric', day: 'numeric' });

// 「2 分钟前」；suffix 为 false 时只要时长（「等了 2 分钟」）
export function formatAgo(ms: number, suffix = true): string {
  if (ms < 60_000) return suffix ? t('time.justNow') : t('time.underMinute');
  return suffix ? t('time.ago', { t: formatElapsed(ms) }) : formatElapsed(ms);
}

export function formatElapsed(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return t('time.justNow');
  if (min < 60) return t('time.minutes', { n: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('time.hours', { n: h });
  return t('time.days', { n: Math.floor(h / 24) });
}
