import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atomicWriteJson, readJsonFile } from './storage/atomic-fs.js';
import { LOCAL_PROTOCOL } from './shared/protocol.js';

export { LOCAL_PROTOCOL };

// Hold a write reservation on a separate, empty file. Never unlink it: competing
// processes must lock the same file even after a crash or through a directory alias.
export function claimLibrary(dataDir: string): boolean {
  mkdirSync(dataDir, { recursive: true });
  const lock = new DatabaseSync(join(dataDir, '.study-book.lock'));
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    if (error instanceof Error && 'errcode' in error && error.errcode === 5) return false; // SQLITE_BUSY
    throw error;
  }
  process.once('exit', () => lock.close());
  return true;
}

// Bind the actual HTTP server, so two different libraries can't win the same port probe.
export async function listenLocal(explicitPort?: number) {
  const server = createServer();
  const first = explicitPort ?? 4310;
  const last = explicitPort ?? first + 19;
  for (let port = first; ; port++) {
    try {
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
      return { server, port: (server.address() as AddressInfo).port };
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && (error.code === 'EADDRINUSE' || error.code === 'EACCES'))) {
        throw error;
      }
      if (port >= last) throw new Error(`端口 ${port} 不可用，请指定其他端口。 Port ${port} is unavailable. Choose another port.`);
    }
  }
}

class IncompatibleOwner extends Error {}

interface Endpoint {
  directoryId: string;
  port: number;
  instanceId: string;
}

const endpointFile = '.study-book-server.json';

function directoryId(dataDir: string) {
  const { dev, ino } = statSync(dataDir, { bigint: true });
  return `${dev}:${ino}`;
}

export function publishEndpoint(dataDir: string, port: number, instanceId: string) {
  return atomicWriteJson(join(dataDir, endpointFile), { directoryId: directoryId(dataDir), port, instanceId });
}

// A copied directory or a stale port after a crash must never select a different library.
export async function runningPort(dataDir: string, waitForOwner = false): Promise<number | undefined> {
  // A double-click can start the second process after the lock is claimed but
  // before the first process has published its endpoint.
  const deadline = Date.now() + (waitForOwner ? 3500 : 0);
  do {
    const port = await readEndpoint(dataDir);
    if (port || Date.now() >= deadline) return port;
    await sleep(120);
  } while (Date.now() < deadline);
}

async function readEndpoint(dataDir: string): Promise<number | undefined> {
  try {
    const endpoint = await readJsonFile<Endpoint>(join(dataDir, endpointFile));
    if (!endpoint || endpoint.directoryId !== directoryId(dataDir)) return;
    const { port, instanceId } = endpoint;
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !instanceId) return;
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return;
    const health = await response.json() as { ok?: boolean; app?: string; instanceId?: string; protocol?:number };
    if (health.ok === true && health.app === 'study-book' && health.instanceId === instanceId) {
      if (health.protocol !== LOCAL_PROTOCOL) {
        throw new IncompatibleOwner(
          '此书库正在使用旧版或不兼容的服务。请先关闭原启动窗口，再从当前目录启动。 ' +
          'An incompatible version of LeafBook is using this library. Close the original launch window and restart from this folder.',
        );
      }
      return port;
    }
  } catch (error) {
    if (error instanceof IncompatibleOwner) throw error;
    // A missing or unverified endpoint never grants permission to open the database.
    return;
  }
}
