import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { uiText } from '../languages.js';

export function windowsSystemTool(tool: 'powershell' | 'reg') {
  const root = process.env.SystemRoot || 'C:\\Windows';
  if (!/^[a-z]:[\\/]/i.test(root)) throw new Error(uiText('Windows 系统目录无效。', 'Invalid Windows system folder.'));
  return win32.join(root, 'System32', tool === 'reg' ? 'reg.exe' : 'WindowsPowerShell\\v1.0\\powershell.exe');
}

// Neither diagnostics (which can echo commands) nor stdin may enter an error.
export function runCredentialTool(exe: string, args: string[], input: string, timeout: number, label: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, timeout });
    let output = '';
    const failed = () => reject(new Error(uiText(label + ' 操作失败，请检查系统加密服务。',
      label + ' failed. Check the system encryption service.')));
    child.once('error', failed);
    child.stdin.once('error', failed);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
    });
    child.once('close', code => (code === 0 ? resolve(output.trim()) : failed()));
    child.stdin.end(input, 'utf8');
  });
}
