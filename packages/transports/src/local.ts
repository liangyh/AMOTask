import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { WebSocketServer } from 'ws';
import type { Kernel } from '@amotask/kernel';
import type { Actor, EventEnvelope } from '@amotask/protocol';

// 本机接口：给桌面界面、托盘、命令行用。
// 它不含业务规则，只把 HTTP 请求翻译成命令和查询，把事件从 WebSocket 推出去。
// 只监听回环地址，除健康检查和界面的静态文件外都要带本机令牌。

export interface LocalServerOptions {
  kernel: Kernel;
  token: string;
  port?: number; // 0 表示随便找一个空闲端口
  uiDir?: string; // 界面的构建产物；给了就由这个服务顺带提供
  corsOrigins?: string[]; // 开发时让 Vite 的页面能访问
  onShutdown?: () => void;
  info?: Record<string, unknown>;
}

export interface LocalServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

// 从本机接口进来的命令，身份都是这台电脑上的这个人
const LOCAL_ACTOR: Actor = { kind: 'member', id: 'local' };
const LOCAL_ORIGINS = new Set(['app', 'tray', 'cli']);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

export async function startLocalServer(opts: LocalServerOptions): Promise<LocalServer> {
  const { kernel: k, token } = opts;
  const uiRoot = opts.uiDir ? resolve(opts.uiDir) : null;

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const authed = (req: IncomingMessage) => req.headers.authorization === `Bearer ${token}`;
  const readBody = (req: IncomingMessage) =>
    new Promise<unknown>((ok, bad) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on('data', (c: Buffer) => {
        size += c.length;
        // 图片要传上来，放宽到 12MB（只听本机，要令牌）
        if (size > 12_000_000) {
          bad(new Error('请求体太大'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
        } catch {
          bad(new Error('请求体不是合法的 JSON'));
        }
      });
      req.on('error', bad);
    });

  const serveStatic = (path: string, res: ServerResponse): boolean => {
    if (!uiRoot) return false;
    const file = normalize(join(uiRoot, path === '/' ? 'index.html' : decodeURIComponent(path)));
    // 解析后的路径必须还在界面目录里
    if (file !== uiRoot && !file.startsWith(uiRoot + sep)) return false;
    if (!existsSync(file) || !statSync(file).isFile()) return false;
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
    return true;
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const origin = req.headers.origin;
      if (origin && opts.corsOrigins?.includes(origin)) {
        res.setHeader('access-control-allow-origin', origin);
        res.setHeader('access-control-allow-headers', 'authorization, content-type');
        if (req.method === 'OPTIONS') return void res.writeHead(204).end();
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        return json(res, 200, { ok: true, name: 'amotask-host', pid: process.pid, seq: k.events.head(), ...opts.info });
      }
      if (url.pathname.startsWith('/api/')) {
        if (!authed(req)) return json(res, 401, { ok: false, code: 'unauthorized', message: '缺少或用错了本机令牌' });
        if (req.method !== 'POST') return json(res, 405, { ok: false, code: 'method_not_allowed', message: '只接受 POST' });
        const body = (await readBody(req)) as Record<string, unknown>;

        if (url.pathname === '/api/command') {
          const from = typeof body.origin === 'string' && LOCAL_ORIGINS.has(body.origin) ? body.origin : 'app';
          const result = await k.commands.dispatch({ id: body.id, type: body.type, payload: body.payload, actor: LOCAL_ACTOR, origin: from });
          return json(res, 200, result);
        }
        if (url.pathname === '/api/query') {
          const seq = k.events.head(); // 先取序号再查，界面从这个序号订阅不会漏
          const r = await k.queries.run(String(body.type), body.params);
          return json(res, 200, r.ok ? { ...r, seq } : r);
        }
        if (url.pathname === '/api/shutdown') {
          json(res, 200, { ok: true });
          return void setTimeout(() => opts.onShutdown?.(), 50);
        }
        return json(res, 404, { ok: false, code: 'not_found', message: `没有接口 ${url.pathname}` });
      }

      if (req.method === 'GET' && serveStatic(url.pathname, res)) return;
      json(res, 404, { ok: false, code: 'not_found', message: '没有这个页面' });
    } catch (e) {
      json(res, 400, { ok: false, code: 'bad_request', message: e instanceof Error ? e.message : String(e) });
    }
  });

  // 事件流：先补发 since 之后的，再推实时的
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/events' || url.searchParams.get('token') !== token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return void socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      let last = Number(url.searchParams.get('since') ?? 0) || 0;
      const push = (e: EventEnvelope) => {
        if (e.seq <= last) return;
        last = e.seq;
        ws.send(JSON.stringify(e));
      };
      // 先订阅再补发：补发期间新来的事件由序号判断去重，不会丢也不会重
      const live: EventEnvelope[] = [];
      let catchingUp = true;
      const off = k.events.subscribe((e) => (catchingUp ? live.push(e) : push(e)));
      for (;;) {
        const batch = k.events.since(last, 500);
        if (!batch.length) break;
        batch.forEach(push);
      }
      catchingUp = false;
      live.forEach(push);
      ws.on('close', off);
      ws.on('error', off);
    });
  });

  await new Promise<void>((ok, bad) => {
    server.once('error', bad);
    server.listen(opts.port ?? 0, '127.0.0.1', ok);
  });
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    close: () =>
      new Promise<void>((ok) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => ok());
        server.closeAllConnections();
      }),
  };
}
