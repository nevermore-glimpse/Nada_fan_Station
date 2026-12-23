// 通过 GitHub API 推送整个项目（github.com 直连被阻断时使用）
// 用法: node push.mjs   （可选环境变量 REPO_DIR / REPO / BRANCH）
// 依赖: git credential manager 中已存 GitHub token
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync, statSync, readdirSync, mkdirSync } from 'fs';
import { join, relative, sep } from 'path';

const REPO = process.env.REPO || 'nevermore-glimpse/Nada_fan_Station';
const BRANCH = process.env.BRANCH || 'main';
const REPODIR = (process.env.REPO_DIR || 'E:/Nada_fan_Station').replace(/\/+$/, '');
const TMP = join(REPODIR, '.push-tmp');
const IPS = ['140.82.112.5', '140.82.113.5', '140.82.121.3', '20.27.177.117'];
mkdirSync(TMP, { recursive: true });

const credRaw = execFileSync('git', ['credential', 'fill'], {
  input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8',
});
const token = credRaw.split('\n').find(l => l.startsWith('password='))?.slice(9);
if (!token) throw new Error('no token');

const EXCLUDE_DIRS = new Set(['.git', 'build_pyi', 'dist', 'build', '.push-tmp', 'node_modules', 'importer']);
function walk(dir) {
  let out = [];
  for (const f of readdirSync(dir)) {
    if (f === '.git' || f.endsWith('.keystore') || f === '.gitattributes') continue;
    const p = join(dir, f);
    const st = statSync(p);
    if (st.isDirectory()) { if (EXCLUDE_DIRS.has(f)) continue; out = out.concat(walk(p)); }
    else out.push(p);
  }
  return out;
}
const FILES = walk(REPODIR).map(p => relative(REPODIR, p).split(sep).join('/'));
console.log(`files to push: ${FILES.length}`);

let n = 0;
const sleep = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const api = (method, path, body = null, attempt = 0) => {
  n++;
  const ip = IPS[attempt % IPS.length];
  const bodyFile = `${TMP}/body${n}.json`;
  const outFile = `${TMP}/out${n}.json`;
  const args = [
    '-sS', '--max-time', '90', '--http1.1', '--resolve', `api.github.com:443:${ip}`,
    '-X', method,
    '-H', `Authorization: Bearer ${token}`,
    '-H', 'Accept: application/vnd.github+json',
    '-H', 'User-Agent: nada-push',
    '-o', outFile, '-w', '%{http_code}',
    `https://api.github.com${path}`,
  ];
  if (body) {
    writeFileSync(bodyFile, JSON.stringify(body));
    args.push('--data-binary', `@${bodyFile}`);
  }
  try {
    const code = execFileSync('curl', args, { encoding: 'utf8' });
    const out = readFileSync(outFile, 'utf8');
    if (code.startsWith('2')) return JSON.parse(out);
    throw new Error(`${method} ${path} -> HTTP ${code}: ${out.slice(0, 200)}`);
  } catch (e) {
    if (attempt >= 9) throw e;
    console.log(`retry ${attempt + 1} ${path} [ip ${ip}]: ${String(e.message).slice(0, 60)}`);
    sleep(1500 * (attempt + 1));
    return api(method, path, body, attempt + 1);
  }
};

// 断点检测：关键文件内容全部一致才视为已推送
try {
  const KEYS = ['README.md', 'app.js', 'recourse/index.json'];
  let same = true;
  for (const k of KEYS) {
    const remote = api('GET', `/repos/${REPO}/contents/${k}?ref=${BRANCH}`);
    const local = readFileSync(`${REPODIR}/${k}`).toString('base64');
    if (remote.content.replace(/\n/g, '') !== local.replace(/\n/g, '')) { same = false; break; }
  }
  if (same) {
    console.log('ALREADY_PUSHED');
    process.exit(0);
  }
} catch { /* 文件不存在，继续推送 */ }

const ref = api('GET', `/repos/${REPO}/git/ref/heads/${BRANCH}`);
const baseCommit = api('GET', `/repos/${REPO}/git/commits/${ref.object.sha}`);

const tree = [];
for (const f of FILES) {
  const content = readFileSync(`${REPODIR}/${f}`);
  const blob = api('POST', `/repos/${REPO}/git/blobs`, { content: content.toString('base64'), encoding: 'base64' });
  tree.push({ path: f, mode: '100644', type: 'blob', sha: blob.sha });
  console.log('blob ok:', f, blob.sha.slice(0, 8));
}

const newTree = api('POST', `/repos/${REPO}/git/trees`, { base_tree: baseCommit.tree.sha, tree });
const commit = api('POST', `/repos/${REPO}/git/commits`, {
  message: process.env.COMMIT_MSG || 'update: 同步呐喊同人站项目内容',
  tree: newTree.sha,
  parents: [baseCommit.sha],
});
api('PATCH', `/repos/${REPO}/git/refs/heads/${BRANCH}`, { sha: commit.sha, force: false });
console.log('PUSHED', commit.sha.slice(0, 10));
