import { execFile } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import type { Kernel, Module } from '@amotask/kernel';
import type { DeviceInfo } from '@amotask/protocol';

// device 模块：这台设备自己的情况——名字、系统、数据目录、版本、装没装 git。
// 现在只有查询。加入组织之后，设备身份、能力上报和设备策略也放在这里。

// 不经过 shell，带超时。没装 git 时不报错，只说没装。
const versionOf = (cmd: string): Promise<{ installed: boolean; version?: string }> =>
  new Promise((resolve) => {
    execFile(cmd, ['--version'], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve({ installed: false });
      resolve({ installed: true, version: /(\d+\.\d+(\.\d+)?)/.exec(stdout)?.[1] });
    });
  });

export function deviceModule(opts: { dataDir: string; version: string }): Module {
  let git: { installed: boolean; version?: string } = { installed: false };
  let gh: { installed: boolean; version?: string } = { installed: false };
  return {
    name: 'device',
    setup(k: Kernel) {
      k.queries.register('device.info', (): DeviceInfo => ({
        name: hostname(), platform: process.platform, arch: process.arch, dataDir: opts.dataDir, version: opts.version, git, gh, home: homedir(),
      }));
    },
    async start() {
      // 启动时探测一次
      [git, gh] = await Promise.all([versionOf('git'), versionOf('gh')]);
    },
  };
}
