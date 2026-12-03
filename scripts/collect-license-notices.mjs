import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const metadata = JSON.parse(execFileSync(process.env.CARGO || 'cargo', [
  'metadata', '--locked', '--format-version', '1', '--filter-platform', 'x86_64-pc-windows-gnu',
  '--manifest-path', 'src-tauri/Cargo.toml',
], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));

function notices(name, version, license, directory, declaredFile) {
  const files = readdirSync(directory, {withFileTypes:true})
    .filter(entry => entry.isFile() && /^(licen[cs]e|notice|copying)([._-]|$)/i.test(entry.name))
    .map(entry => entry.name);
  if (declaredFile && !files.includes(declaredFile)) files.push(declaredFile);
  if (!files.length) throw new Error(`No license text found for ${name}@${version}`);
  return [`${name} ${version}  ·  ${license || 'See included text'}`,
    ...files.sort().map(file => `--- ${file} ---\n${readFileSync(join(directory,file),'utf8').trimEnd()}`)].join('\n\n');
}

const frontend = json(join(root, 'package.json'));
const npm = Object.keys(frontend.dependencies).map(name => {
  const directory = join(root, 'node_modules', name);
  const pkg = json(join(directory, 'package.json'));
  return notices(name, pkg.version, pkg.license, directory);
});
const app = metadata.resolve.nodes.find(node => node.id === metadata.resolve.root);
const native = app.deps.filter(dep => dep.dep_kinds.some(kind => kind.kind === null)).map(dep => {
  const pkg = metadata.packages.find(item => item.id === dep.pkg);
  return notices(pkg.name, pkg.version, pkg.license, dirname(pkg.manifest_path), pkg.license_file);
});
const document = [
  'CyberGame — 直接依赖的许可证与声明 / Direct dependency licenses and notices',
  '以下文本来自构建所用的 npm 软件包和 Rust crate。',
  ...[...npm,...native].sort(),
].join('\n\n============================================================\n\n');
writeFileSync(join(root, 'public', 'third-party-notices.txt'), `${document}\n`);
