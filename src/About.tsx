import { useState } from 'react';
import { Download } from 'lucide-react';
import { api, message, stamp, type PreviousRun } from './api';
import { Panel, Status, useQuery } from './ui';

const versionPattern = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const latestReleaseUrl = 'https://api.github.com/repos/Yangzhou-Y/CyberGame/releases/latest';
const maximumLocalPackageSize = 128 * 1024 * 1024;
type Release = {version: string; artifacts: {name: string; sha256: string; bytes?: number}[]};

function readRelease(record: ReturnType<typeof JSON.parse>): Release {
  if (record?.product !== 'CyberGame' || record.platform !== 'windows-x64' ||
      typeof record.version !== 'string' || !versionPattern.test(record.version)) {
    throw new Error('请选择 CyberGame Windows x64 的发行清单。');
  }
  const names = new Set([`CyberGame-${record.version}-x64-setup.exe`, `CyberGame-${record.version}-portable-x64.zip`]);
  const artifacts: unknown = record.artifacts;
  if (!Array.isArray(artifacts) || artifacts.length !== names.size || !artifacts.every((item: unknown) =>
    item && typeof item === 'object' && 'name' in item && 'sha256' in item &&
    typeof item.name === 'string' && names.delete(item.name) && typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(item.sha256) &&
    (!('bytes' in item) || typeof item.bytes === 'number' && Number.isSafeInteger(item.bytes) && item.bytes > 0))) {
    throw new Error('发行清单缺少有效的安装包和便携包校验信息。');
  }
  return {version:record.version, artifacts};
}

async function fetchLatestRelease(): Promise<Release> {
  const response = await fetch(latestReleaseUrl, {
    headers: {Accept: 'application/vnd.github+json'},
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new Error('无法连接 GitHub，请检查网络后重试。'); });
  if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
    throw new Error('GitHub 暂时限制更新查询，请稍后重试。');
  }
  if (!response.ok) throw new Error(`GitHub 未返回可用的发行信息（HTTP ${response.status}）。`);
  const latest = await response.json();
  const tag = latest?.tag_name;
  const version = typeof tag === 'string' && tag.startsWith('v') ? tag.slice(1) : '';
  if (!versionPattern.test(version) || latest.draft !== false || latest.prerelease !== false || !Array.isArray(latest.assets)) {
    throw new Error('GitHub 未返回有效的正式版本。');
  }
  const packageNames = [`CyberGame-${version}-x64-setup.exe`, `CyberGame-${version}-portable-x64.zip`];
  return readRelease({product:'CyberGame', platform:'windows-x64', version, artifacts: latest.assets
    .filter((asset: {name?: string; state?: string}) => asset?.state === 'uploaded' && packageNames.includes(asset.name ?? ''))
    .map((asset: {name: string; size?: number; digest?: string}) => ({
      name: asset.name, bytes: asset.size, sha256: typeof asset.digest === 'string' && asset.digest.startsWith('sha256:') ? asset.digest.slice(7) : '',
    }))});
}

function compareVersions(latest: string, current: string) {
  const published = latest.split('.').map(Number);
  const installed = current.split('.').map(Number);
  return published.map((part,index) => part - installed[index]).find(value => value !== 0) ?? 0;
}

async function loadNotices() {
  const response = await fetch('/third-party-notices.txt');
  if (!response.ok) throw new Error('无法读取随应用交付的许可证文本。');
  return response.text();
}

const loadRuns = () => api('previous_runs');
const windowLabels = {visible:'窗口可见', minimized:'已最小化', hidden:'窗口隐藏'};
function runSummary(run: PreviousRun) {
  const status = run.finished != null ? '退出流程已完成' : run.exiting != null ? '仅记录到开始退出' : '未记录退出';
  const title = `CyberGame ${run.version} · PID ${run.pid} · 启动于 ${stamp(run.started)}`;
  const state = run.observed != null && run.window && run.sampling != null
    ? `最后记录于 ${stamp(run.observed)} · ${windowLabels[run.window]} · ${run.sampling ? '正在采样' : '采样暂停'}`
    : '没有窗口状态记录';
  const exit = run.finished ?? run.exiting;
  return {title, state, status:exit == null ? status : `${status} · ${stamp(exit)}`};
}

function RunHistory({append, remaining}: {append: (value:string) => void; remaining:number}) {
  const [expanded, setExpanded] = useState(false);
  const runs = useQuery(loadRuns,expanded);
  return <section className="run-history">
    <div className="row"><h3>运行记录</h3>
      <button className="table-link" aria-expanded={expanded} aria-controls="previous-runs"
        onClick={()=>setExpanded(!expanded)}>{expanded ? '收起记录' : '查看运行记录'}</button>
    </div>
    <p className="muted">本机保留此前 5 次启动的状态。添加到反馈后可先编辑，应用不会自动上传。</p>
    <div id="previous-runs" hidden={!expanded}>
      <Status busy={runs.busy} error={runs.error} empty={runs.data?.length===0 ? '此数据目录还没有以往的运行记录。' : undefined}/>
      {runs.data?.some(run=>run.finished==null) && <div className="notice warn">
        强制结束、断电或写入失败都可能导致记录不完整。最后记录时间和实际退出时间可能不同。
      </div>}
      {runs.data?.map((run,index)=>{
        const {title,state,status}=runSummary(run);
        const text = [title,state,status].join('\n');
        const full = text.length > remaining;
        return <article key={index}>
          <div className="row between">
            <strong className={run.finished==null?'warn':''}>{status}</strong>
            <button className="table-link" disabled={full} onClick={()=>append(text)}>{full?'反馈剩余字数不足':'添加到反馈'}</button>
          </div>
          <p>{title}</p><p className="muted">{state}</p>
        </article>;
      })}
    </div>
  </section>;
}

export function About({version}: {version?: string}) {
  const notices = useQuery(loadNotices,false);
  const [showNotices, setShowNotices] = useState(false);
  const [release, setRelease] = useState<Release>();
  const [releaseSource, setReleaseSource] = useState<'local' | 'github'>('local');
  const [releaseError, setReleaseError] = useState('');
  const [checking, setChecking] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [packageResult, setPackageResult] = useState('');
  const [packageError, setPackageError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [saveResult, setSaveResult] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [linkError, setLinkError] = useState<{page: 'release' | 'feedback'; message: string}>();
  const current = version && versionPattern.test(version) ? version : undefined;
  const check = async (file?: File) => {
    setReleaseSource(file ? 'local' : 'github');
    setChecking(true);
    setRelease(undefined);
    setReleaseError('');
    setPackageResult('');
    setPackageError('');
    try {
      if (file && (file.size === 0 || file.size > 16384)) throw new Error('发行清单必须小于或等于 16 KiB。');
      setRelease(file ? readRelease(JSON.parse(await file.text())) : await fetchLatestRelease());
    } catch (error) {
      setReleaseError(error instanceof SyntaxError ? '无法读取发行清单的 JSON 格式。' : error instanceof Error ? error.message : '无法读取发行清单。');
    } finally { setChecking(false); }
  };
  const openPage = async (page: 'release' | 'feedback') => {
    setLinkError(undefined);
    try { await api('open_project_page', {page}); }
    catch (error) { setLinkError({page, message: message(error)}); }
  };
  const verifyPackage = async (file: File) => {
    setPackageResult('');
    setPackageError('');
    setVerifying(true);
    try {
      const expected = release?.artifacts.find(item=>item.name === file.name);
      if (!expected) throw new Error('文件名与所选发行清单中的发布包不匹配。');
      if (expected.bytes != null && file.size !== expected.bytes) throw new Error('文件大小与所选发行清单不匹配。');
      if (file.size > maximumLocalPackageSize) throw new Error('界面可校验最多 128 MiB 的发布包。');
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
      const actual = Array.from(hash,byte=>byte.toString(16).padStart(2,'0')).join('');
      if (actual !== expected.sha256.toLowerCase()) throw new Error('文件的 SHA-256 与所选发行清单不匹配。');
      setPackageResult(`${file.name} 的 SHA-256 与所选发行清单一致。`);
    } catch (error) {
      setPackageError(message(error));
    } finally {
      setVerifying(false);
    }
  };
  const showLicenses = () => {
    setShowNotices(!showNotices);
    if (!showNotices && !notices.data && !notices.busy) void notices.run();
  };
  const saveFeedback = async () => {
    setSaving(true);
    setSaveResult('');
    setSaveError('');
    try { setSaveResult(await api('save_feedback',{details:feedback})); }
    catch (error) { setSaveError(message(error)); }
    finally { setSaving(false); }
  };
  const delta = release && current ? compareVersions(release.version,current) : undefined;
  return <Panel title="关于 CyberGame" detail={`版本 ${version ?? '读取中'} · Windows 本地性能工具`}>
    <div className="about-grid">
      <section>
        <h3>检查更新</h3>
        <button className="button secondary" disabled={!current || checking || verifying} onClick={() => void check()}>在线检查更新</button>
        <button className="button secondary" onClick={() => void openPage('release')}>打开下载页</button>
        <Status error={linkError?.page === 'release' ? linkError.message : ''}/>
        <p className="muted">也可使用随发布包提供的发行清单离线检查。</p>
        <label htmlFor="release-manifest">发行清单 JSON</label>
        <input id="release-manifest" type="file" accept=".json,application/json" disabled={!current || checking || verifying} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void check(file);
        }}/>
        <Status error={releaseError}/>
        {checking && <div className="notice" role="status">{releaseSource === 'github' ? '正在检查 GitHub 正式版本…' : '正在读取发行清单…'}</div>}
        {release && delta != null && <>
          <div className="notice" role="status">{releaseSource === 'github'
            ? (delta > 0 ? 'GitHub 有新的正式版本' : delta < 0 ? '当前版本高于 GitHub 正式版本' : '当前已是 GitHub 最新正式版本')
            : (delta > 0 ? '所选清单包含较新版本' : delta < 0 ? '当前版本比所选清单更新' : '当前版本与所选清单一致')} · {release.version}</div>
          <details><summary>发布包与 SHA-256</summary>
            <ul className="about-hashes">{release.artifacts.map(artifact => <li key={artifact.name}>{artifact.name}<code>{artifact.sha256}</code></li>)}</ul>
          </details>
          <label htmlFor="release-package">校验本地发布包</label>
          <input id="release-package" type="file" accept=".exe,.zip" disabled={verifying} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void verifyPackage(file);
          }}/>
          <Status error={packageError}/>
          {verifying && <div className="notice" role="status">正在计算文件的 SHA-256…</div>}
          {packageResult && <div className="notice" role="status">{packageResult}</div>}
        </>}
      </section>
      <section>
        <h3>反馈</h3>
        <button className="button secondary" onClick={() => void openPage('feedback')}>在 GitHub 提交反馈</button>
        <Status error={linkError?.page === 'feedback' ? linkError.message : ''}/>
        <p className="muted">可先保存反馈文本。文件仅包含应用版本和你填写的内容。</p>
        <label htmlFor="feedback-draft">反馈内容</label>
        <textarea id="feedback-draft" rows={4} maxLength={4000} disabled={saving} value={feedback} onChange={event => {
          setFeedback(event.target.value);
          setSaveError('');
          setSaveResult('');
        }}/>
        <button className="button secondary" disabled={saving || !feedback.trim()} onClick={() => void saveFeedback()}><Download size={15}/>保存反馈文本</button>
        <Status error={saveError}/>
        {saving && <div className="notice" role="status">正在保存反馈文本…</div>}
        {saveResult && <div className="notice" role="status">反馈已保存到 <code aria-label="反馈文件路径">{saveResult}</code></div>}
      </section>
      <RunHistory remaining={4000-feedback.length-(feedback ? 2 : 0)} append={text=>{
        setFeedback(feedback ? feedback+'\n\n'+text : text);
        setSaveError('');
        setSaveResult('');
        document.getElementById('feedback-draft')?.focus();
      }}/>
      <section className="about-licenses">
        <h3>开源依赖许可证</h3>
        <button className="button secondary" aria-expanded={showNotices} onClick={showLicenses}>{showNotices ? '收起许可证' : '查看许可证'}</button>
        {showNotices && <>
          <Status busy={notices.busy} error={notices.error}/>
          {notices.data && <pre tabIndex={0} aria-label="直接依赖的许可证文本">{notices.data}</pre>}
        </>}
      </section>
    </div>
  </Panel>;
}
