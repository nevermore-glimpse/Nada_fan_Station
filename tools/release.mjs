// 创建 GitHub Release 并上传资产（带重试与 IP 轮换）
// 用法: node release.mjs <tag> <title> <body.md 文件路径> <资产1> [资产2 ...]
// 可选环境变量: REPO / REPO_DIR
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { basename, join } from 'path';

const REPO = process.env.REPO || 'nevermore-glimpse/Nada_fan_Station';
const TMP = join(process.env.REPO_DIR || 'E:/Nada_fan_Station', '.push-tmp');
const IPS = ['140.82.112.5', '140.82.113.5', '140.82.121.3', '20.27.177.117'];
const UPLOAD_IPS = ['140.82.112.10', '140.82.113.10', '140.82.121.10'];

const [tag, title, bodyFile, ...assetFiles] = process.argv.slice(2);
if (!tag || !title || !bodyFile || !assetFiles.length) {
  console.error('用法: node release.mjs <tag> <title> <body.md> <asset1> [asset2...]');
  process.exit(1);
}

const credRaw = execFileSync('git', ['credential', 'fill'], {
  input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8',
});
const token = credRaw.split('\n').find(l => l.startsWith('password='))?.slice(9);

let n = 0;
const sleep = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const curlJson = (host, ip, method, url, headers, bodyFile = null) => {
  n++;
  const outFile = `${TMP}/rel${n}.out`;
  const args = ['-sS', '--max-time', '120', '--http1.1', '--resolve', `${host}:443:${ip}`,
    '-X', method, '-o', outFile, '-w', '%{http_code}', url];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  if (bodyFile) args.push('--data-binary', `@${bodyFile}`);
  const code = execFileSync('curl', args, { encoding: 'utf8' });
  return { code, out: readFileSync(outFile, 'utf8') };
};

const api = (method, path, bodyObj = null, attempt = 0) => {
  const ip = IPS[attempt % IPS.length];
  let bodyFile = null;
  const headers = { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json', 'User-Agent': 'nada-push' };
  if (bodyObj !== null) {
    bodyFile = `${TMP}/relbody${n}.json`;
    writeFileSync(bodyFile, JSON.stringify(bodyObj));
    headers['Content-Type'] = 'application/json';
  }
  try {
    const { code, out } = curlJson('api.github.com', ip, method, `https://api.github.com${path}`, headers, bodyFile);
    if (code.startsWith('2')) return JSON.parse(out);
    throw new Error(`${method} ${path} -> HTTP ${code}: ${out.slice(0, 200)}`);
  } catch (e) {
    if (attempt >= 8) throw e;
    if (!String(e.message).includes('HTTP')) console.log(`retry ${attempt + 1} ${path} [${ip}]`);
    sleep(1500 * (attempt + 1));
    return api(method, path, bodyObj, attempt + 1);
  }
};

let rel = null;
const existing = api('GET', `/repos/${REPO}/releases`).find(r => r.tag_name === tag);
if (existing) {
  rel = existing;
  console.log('RELEASE_EXISTS', rel.id);
} else {
  rel = api('POST', `/repos/${REPO}/releases`, {
    tag_name: tag,
    target_commitish: process.env.BRANCH || 'main',
    name: title,
    body: readFileSync(bodyFile, 'utf8'),
    draft: false,
    prerelease: false,
  });
  console.log('RELEASE_CREATED', rel.id, rel.html_url);
}

const uploaded = (api('GET', `/repos/${REPO}/releases/${rel.id}/assets`) || []).map(a => a.name);

// 生成 checksums.txt（覆盖所有待传资产）
const hashLines = assetFiles.map(f => `${createHash('sha256').update(readFileSync(f)).digest('hex')}  ${basename(f)}`).join('\n') + '\n';

for (const f of [...assetFiles, { name: 'checksums.txt' }]) {
  const isChecksum = typeof f === 'string' ? false : true;
  const filePath = isChecksum ? null : f;
  const name = isChecksum ? 'checksums.txt' : basename(f);
  if (uploaded.includes(name)) { console.log('ASSET_EXISTS', name); continue; }
  const src = isChecksum ? null : filePath;
  const content = isChecksum ? hashLines : readFileSync(src);
  writeFileSync(`${TMP}/${name}`, content);
  const url = `https://uploads.github.com/repos/${REPO}/releases/${rel.id}/assets?name=${name}`;
  let ok = false;
  for (let attempt = 0; attempt < 8 && !ok; attempt++) {
    const ip = UPLOAD_IPS[attempt % UPLOAD_IPS.length];
    try {
      const { code, out } = curlJson('uploads.github.com', ip, 'POST', url, {
        'Authorization': `Bearer ${token}`,
        'Content-Type': name.endsWith('.txt') ? 'text/plain' : 'application/octet-stream',
        'User-Agent': 'nada-push',
      }, `${TMP}/${name}`);
      if (code.startsWith('2')) { ok = true; console.log('ASSET_OK', name); }
      else throw new Error(`HTTP ${code} ${out.slice(0, 120)}`);
    } catch (e) {
      console.log(`retry ${attempt + 1} upload ${name} [${ip}]: ${String(e.message).slice(0, 70)}`);
      sleep(2000 * (attempt + 1));
    }
  }
  if (!ok) throw new Error('ASSET_UPLOAD_FAILED ' + name);
}
console.log('RELEASE_DONE', rel.html_url);
