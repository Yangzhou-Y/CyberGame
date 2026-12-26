import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { HighRisk, ProtectedGroup, RuleCatalog } from './api';

const levels = { LOW:'低风险', MEDIUM:'需确认', HIGH:'高风险', BLOCKED:'禁止执行' };

export function ProtectedTargets({groups}: {groups:ProtectedGroup[]}) {
  if (!groups.length) return null;
  return <section className="protected-targets" aria-label="已保护的项目">
    <strong><ShieldCheck size={16} aria-hidden="true"/>已保护 {groups.reduce((n,g)=>n+g.count,0)} 项 · 禁止执行</strong>
    <ul>{groups.map(group => <li key={group.id}>
      <b>{group.target}{group.rule_id === 'cleanup.protected' && ` · ${group.count} 个文件`}</b>
      <span>{group.reason}</span>
    </li>)}</ul>
  </section>;
}

export function RuleDetails({catalog, ids}: {catalog:RuleCatalog; ids:string[]}) {
  const rules = [...new Set(ids)].map(id => catalog[id]);
  if (!rules.length) return null;
  return <details className="rule-details">
    <summary>查看操作规则与恢复方法（{rules.length}）</summary>
    {rules.map(rule => <section key={rule.id} aria-label={rule.name}>
      <strong>{rule.name} · {levels[rule.level]}</strong>
      <small>{rule.id} · {rule.category} · {rule.platform} · {rule.level === 'BLOCKED' ? '不可授权执行' : rule.requires_admin ? '需要管理员权限' : '无需提升权限'}</small>
      <dl>
        <dt>检测依据</dt><dd>{rule.detection}</dd>
        <dt>执行条件</dt><dd>{rule.condition}</dd>
        <dt>操作参数</dt><dd>{rule.parameters}</dd>
        <dt>结果核验</dt><dd>{rule.verification}</dd>
        <dt>恢复方法</dt><dd>{rule.rollback}</dd>
      </dl>
    </section>)}
  </details>;
}

// Each caller memoizes an immutable selection for the current preview and mode.
// A replaced selection needs new consent even when its item count is unchanged.
export function useRiskConsent(selection:HighRisk) {
  const [accepted, setAccepted] = useState<HighRisk>();
  const {files,pids} = selection;
  const checked = accepted === selection;
  const required = files.length + pids.length > 0;
  const label = [
    files.length ? `永久删除 ${files.length} 个文件，无法还原` : '',
    pids.length ? `结束 ${pids.length} 个进程，可能丢失未保存的数据` : '',
  ].filter(Boolean).join('。');
  return {
    blocked: required && !checked,
    approval: required && checked ? accepted : undefined,
    control: required && <label className="risk-consent">
      <input type="checkbox" checked={checked} aria-label="确认所选高风险操作"
        onChange={event => setAccepted(event.target.checked ? selection : undefined)}/>
      <span>我已核对所选目标，同意{label}。</span>
    </label>,
  };
}
