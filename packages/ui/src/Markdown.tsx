import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

// agent 的回复按 Markdown 显示。内容是 agent 生成的，不能全信：
// 不执行原始 HTML（react-markdown 默认就不渲染），链接只认 http 和 https，图片不加载、只显示成文字。

const components: Components = {
  a({ href, children }) {
    if (!href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
    // 在桌面应用里会交给系统浏览器打开
    return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>;
  },
  img({ alt, src }) {
    return <span className="text-fg3">［图片：{alt || (typeof src === 'string' ? src : '')}］</span>;
  },
};

// 流式输出时文字会频繁更新；文字没变就不重新解析
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown>
    </div>
  );
});
