import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { SourceError } from '../ai/source-text.js';

const special = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  special.addSubnet(network, prefix);

// 仅接受 IPv6 全球单播范围内的普通地址，排除协议专用、文档和 6to4 地址。
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
special.addSubnet('2001::', 23, 'ipv6');
special.addSubnet('2001:db8::', 32, 'ipv6');
special.addSubnet('2002::', 16, 'ipv6');
special.addSubnet('3fff::', 20, 'ipv6');

export function isPrivateOrLoopbackIp(ip: string): boolean {
  switch (isIP(ip)) {
    case 4:
      return special.check(ip);
    case 6:
      return ip.includes('%') || !globalV6.check(ip, 'ipv6') || special.check(ip, 'ipv6');
    default:
      return true;
  }
}

const internalName = /(?:^|\.)(localhost|local|internal|lan|localdomain|home|home\.arpa)$/;

export async function resolvePublicUrl(url: URL): Promise<LookupFunction> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SourceError('仅支持抓取 http:// 或 https:// 网页链接。', 'Only http:// and https:// links are supported.');
  }
  if (url.username || url.password) throw new SourceError('网页链接不能包含用户名或密码。', 'Remove the username and password from the link.');

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  const name = host.replace(/\.$/, '');
  if (
    !family &&
    (!name.includes('.') ||
      internalName.test(name) ||
      name.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
  ) {
    throw new SourceError('仅允许抓取公共网页，请检查域名。', 'Only public web pages are allowed. Check the domain name.');
  }

  const records = family
    ? [{ address: host, family }]
    : await lookup(host, { all: true }).catch(() => {
        throw new SourceError('无法解析网页域名，请检查网址或网络。', 'Could not resolve the domain name. Check the URL or your network connection.');
      });
  if (!records.length || records.some(r => isPrivateOrLoopbackIp(r.address))) {
    throw new SourceError('仅允许抓取公共网页，已拦截本机、内网或保留地址。',
      'Only public web pages are allowed. Local, private and reserved addresses are blocked.');
  }

  // 保留原域名用于 Host 和 TLS，只给这一次直连提供已经全部验证过的地址。
  return (hostname, options, callback) => {
    if (hostname !== host) return callback(new SourceError('连接目标与已验证的域名不一致。',
      'The connection target does not match the verified domain.'), '');
    if (options.all) return callback(null, records);
    callback(null, records[0]!.address, records[0]!.family);
  };
}

export function parseWebUrl(rawUrl: string): URL {
  const url = URL.parse(rawUrl);
  if (!url) throw new SourceError('请输入合法的网页链接（需以 http:// 或 https:// 开头）。',
    'Enter a valid URL starting with http:// or https://.');
  return url;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  const url = parseWebUrl(rawUrl);
  await resolvePublicUrl(url);
  return url;
}
