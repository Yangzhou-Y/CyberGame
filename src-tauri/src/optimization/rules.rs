//! The planner and the final authorization check share this closed rule set.
//! SQLite stores historical descriptions only. It cannot grant access.
use super::{Item, Mode, Plan, ProcessAction};
use crate::cleaner::Group;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Risk {
    Low,
    Medium,
    High,
    Blocked,
}

#[derive(Clone, Copy, Serialize)]
pub(super) struct Rule {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub level: Risk,
    pub detection: &'static str,
    pub condition: &'static str,
    pub parameters: &'static str,
    pub rollback: &'static str,
    pub verification: &'static str,
    pub platform: &'static str,
    pub requires_admin: bool,
}

const SYSTEM: Rule = Rule {
    id: "system.inspect",
    name: "检查本机配置",
    category: "系统配置检查",
    level: Risk::Low,
    detection: "读取本机 Windows 信息和最近一次监控采样",
    condition: "已有系统采样",
    parameters: "Windows 版本、逻辑线程数、物理内存总量",
    rollback: "只读，无需恢复",
    verification: "在结果中核对系统版本、线程数和内存容量",
    platform: "Windows 11",
    requires_admin: false,
};

const POWER: Rule = Rule {
    id: "power.inspect",
    name: "读取活动电源策略",
    category: "电源策略检查",
    detection: "查询 Windows 当前活动电源计划",
    condition: "系统允许查询电源配置",
    parameters: "活动计划名称和标识符",
    verification: "检查电源查询结果与返回状态",
    ..SYSTEM
};

const PROCESSES: Rule = Rule {
    id: "process.inspect",
    name: "检查后台进程",
    category: "后台进程管理",
    detection: "枚举当前账户可见的进程",
    condition: "可读取进程列表",
    parameters: "可见进程数量与列表前五项",
    verification: "在结果中核对进程数量和名称",
    ..SYSTEM
};

const STARTUP: Rule = Rule {
    id: "startup.shortcut",
    name: "禁用启动快捷方式",
    category: "启动项优化",
    level: Risk::Medium,
    detection: "当前用户启动目录中可备份的快捷方式",
    condition: "文件与预览一致，备份位置可用且无同名冲突",
    parameters: "快捷方式名称和扫描时的文件身份",
    rollback: "在恢复中心还原，保留同名的新文件",
    verification: "核对移动前后的路径与文件身份",
    ..SYSTEM
};

pub(super) const PROTECTED_STARTUP: Rule = Rule {
    id: "startup.protected",
    name: "保护启动快捷方式",
    level: Risk::Blocked,
    detection: "备份位置存在同名文件，或无法核验文件及目录",
    condition: "禁止禁用，核实备份与快捷方式后重新检查",
    parameters: "当前用户启动快捷方式名称",
    rollback: "未移动快捷方式，原备份保持不变",
    verification: "预览排除该快捷方式，拒绝包含此项目的执行请求",
    ..STARTUP
};

pub(super) const PROTECTED_CACHE: Rule = Rule {
    id: "cleanup.protected",
    name: "保护应用缓存与日志",
    category: "应用缓存清理",
    level: Risk::Blocked,
    detection: "应用正在运行，或当前账户无法确认应用已退出",
    condition: "禁止删除和隔离，确认应用已完全退出后重新检查",
    parameters: "应用名称和受保护文件数量",
    rollback: "文件仍在原位置，无需还原",
    verification: "预览排除这些文件，执行其他缓存操作前再次核对应用状态",
    ..SYSTEM
};

pub(super) const ISOLATE: Rule = Rule {
    id: "cleanup.isolate",
    name: "隔离清理文件",
    category: "磁盘空间优化",
    level: Risk::Medium,
    detection: "清理扫描列出的合规文件",
    condition: "同卷隔离可用，文件身份、大小和修改时间保持不变，相关应用已退出",
    parameters: "扫描时的文件路径、身份和大小",
    rollback: "在恢复中心按隔离记录还原到原位置",
    verification: "在恢复中心核对隔离记录和文件状态",
    ..SYSTEM
};

const DELETE: Rule = Rule {
    id: "cleanup.temp",
    name: "删除临时文件",
    level: Risk::High,
    detection: "允许的临时目录中超过 48 小时的 .tmp 文件",
    condition: "复核目录、文件身份、修改时间、大小及应用退出条件，单独确认永久删除",
    rollback: "永久删除，无法通过恢复中心还原",
    verification: "检查 Windows 对已核验文件句柄的删除结果，按文件逻辑大小统计",
    ..ISOLATE
};

pub(super) fn deletion(group: Group) -> Rule {
    match group {
        Group::Temporary => DELETE,
        Group::BrowserCache => Rule {
            id: "cleanup.browser",
            name: "删除浏览器缓存",
            category: "应用缓存清理",
            detection: "受支持浏览器标准配置目录中已识别的缓存条目",
            ..DELETE
        },
        Group::AppCache => Rule {
            id: "cleanup.cache",
            name: "删除应用缓存",
            category: "应用缓存清理",
            detection: "受支持应用标准目录中可重新生成的缓存条目",
            ..DELETE
        },
        Group::Logs => Rule {
            id: "cleanup.log",
            name: "删除旧应用日志",
            detection: "受支持应用旧会话目录中的已识别日志",
            ..DELETE
        },
        Group::Installer => Rule {
            id: "cleanup.installer",
            name: "清理安装器临时文件",
            detection: "临时目录中超过 7 天的已知 NSIS 插件残留",
            ..DELETE
        },
    }
}

pub(super) const STOP: Rule = Rule {
    id: "process.stop",
    name: "结束后台进程",
    category: "后台进程整理",
    level: Risk::High,
    detection: "Program Files 中无可见窗口、CPU 不高于 1.5%、内存至少 30 MiB 的合规候选",
    condition: "复核 PID、启动时间、路径和空闲状态，排除受保护进程，单独确认结束",
    parameters: "所选 PID、启动时间和可执行文件路径",
    rollback: "需手动重启程序，未保存的数据无法恢复",
    verification: "等待原进程退出并记录结果",
    ..SYSTEM
};

pub(super) const SUPPRESS: Rule = Rule {
    id: "process.suppress",
    name: "压制后台进程",
    level: Risk::Medium,
    condition: "复核原进程身份与空闲状态，排除受保护和已压制的进程，先保存恢复记录",
    rollback: "在总览恢复原进程优先级和可用的效率模式设置",
    verification: "核对优先级变更结果与待恢复列表",
    ..STOP
};

pub(super) const BOOST: Rule = Rule {
    id: "power.boost",
    name: "启用 Boost 电源计划",
    level: Risk::Medium,
    detection: "读取当前活动计划并保存其标识符",
    condition: "用户选择切换，原计划未变化，且没有待恢复的 Boost 计划",
    parameters: "独立高性能计划，接通电源时最低处理器状态 100%",
    rollback: "在总览恢复原计划，保留之后手动切换的计划",
    verification: "核对 Windows 活动计划与临时计划标识符",
    ..POWER
};

impl Item {
    pub(super) fn rule(&self, mode: Mode) -> Rule {
        match self {
            Self::System => SYSTEM,
            Self::Power => POWER,
            Self::Processes => PROCESSES,
            Self::Startup(..) => STARTUP,
            Self::Blocked { rule, .. } => **rule,
            Self::Process(_) => STOP,
            Self::Suppress(_) => SUPPRESS,
            Self::Cleanup(_) if mode == Mode::Quarantine => ISOLATE,
            Self::Cleanup(file) => deletion(file.group),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HighRisk {
    files: Vec<usize>,
    pids: Vec<u32>,
}

pub struct Consent {
    pub confirmed: bool,
    pub high_risk: HighRisk,
}

impl Consent {
    // A dashboard Process item is converted to Suppress only after validation.
    // Never consume the plan, journal an attempt or change a target on mismatch.
    pub(super) fn check(
        &self,
        plan: &Plan,
        selected: &BTreeSet<usize>,
        mode: Mode,
        action: ProcessAction,
    ) -> Result<(), String> {
        let mut files = BTreeSet::new();
        let mut pids = BTreeSet::new();
        for &index in selected {
            let item = plan.items.get(index).ok_or("操作目标不在预览中")?;
            let rule = match item {
                Item::Process(_) if action == ProcessAction::Suppress => SUPPRESS,
                _ => item.rule(mode),
            };
            if rule.level == Risk::Blocked {
                return Err("清单包含禁止执行的项目，请重新检查".into());
            }
            if rule.level == Risk::High {
                match item {
                    Item::Cleanup(_) => {
                        files.insert(index);
                    }
                    Item::Process(p) => {
                        pids.insert(p.pid);
                    }
                    _ => return Err("未支持的高风险操作，已阻止执行".into()),
                }
            }
        }
        let approved = &self.high_risk;
        if !self.confirmed
            || files.len() != approved.files.len()
            || pids.len() != approved.pids.len()
            || !approved.files.iter().all(|id| files.remove(id))
            || !approved.pids.iter().all(|id| pids.remove(id))
        {
            return Err("高风险确认与预览不符，请重新核对永久删除文件和结束进程清单".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{optimization::Kind, storage::Store, windows::BackgroundProcess};
    use std::{path::Path, time::Instant};

    #[test]
    fn protected_groups_cannot_be_authorized_even_as_part_of_a_valid_batch() {
        for rule in [&PROTECTED_CACHE, &PROTECTED_STARTUP] {
            let plan = Plan {
                id: 1,
                kind: Kind::Standard,
                created: Instant::now(),
                items: vec![
                    Item::System,
                    Item::Blocked {
                        rule,
                        target: "fixture".into(),
                        reason: "unavailable".into(),
                        count: 2,
                    },
                ],
            };
            for mode in [Mode::Delete, Mode::Quarantine] {
                assert_eq!(plan.items[1].rule(mode).level, Risk::Blocked);
                for files in [vec![], vec![1]] {
                    let consent = Consent {
                        confirmed: true,
                        high_risk: HighRisk {
                            files,
                            pids: vec![],
                        },
                    };
                    let denied =
                        consent.check(&plan, &BTreeSet::from([0, 1]), mode, ProcessAction::End);
                    assert!(denied.unwrap_err().contains("禁止执行"));
                }
            }
        }
    }

    #[test]
    fn end_requires_exact_pid_authorization_and_suppress_rejects_it() {
        let plan = Plan {
            id: 1,
            kind: Kind::OneClick,
            created: Instant::now(),
            items: [42, 47]
                .map(|pid| {
                    Item::Process(BackgroundProcess {
                        pid,
                        started: 8,
                        name: "example.exe".into(),
                        path: "example.exe".into(),
                        memory: 32 << 20,
                    })
                })
                .into(),
        };
        let selected = BTreeSet::from([0, 1]);
        let check = |pids, action| {
            Consent {
                confirmed: true,
                high_risk: HighRisk {
                    files: vec![],
                    pids,
                },
            }
            .check(&plan, &selected, Mode::Delete, action)
        };
        for ids in [
            vec![],
            vec![42],
            vec![42, 42],
            vec![42, 48],
            vec![42, 47, 48],
        ] {
            assert!(check(ids, ProcessAction::End).is_err());
        }
        assert!(check(vec![47, 42], ProcessAction::End).is_ok());
        assert!(check(vec![42, 47], ProcessAction::Suppress).is_err());
        assert!(check(vec![], ProcessAction::Suppress).is_ok());
    }

    #[test]
    fn compiled_rule_ids_agree_with_persisted_operation_history() {
        let store = Store::open(Path::new(":memory:")).unwrap();
        let mut ids = BTreeSet::new();
        for rule in [
            SYSTEM,
            POWER,
            PROCESSES,
            STARTUP,
            STOP,
            SUPPRESS,
            BOOST,
            ISOLATE,
            deletion(Group::Temporary),
            deletion(Group::AppCache),
            deletion(Group::BrowserCache),
            deletion(Group::Logs),
            deletion(Group::Installer),
        ] {
            assert!(ids.insert(rule.id));
            store.audit_begin(10, rule.name, "test").unwrap();
            assert_eq!(
                store.history(1).unwrap()["operations"][0]["rule_id"],
                rule.id
            );
        }
    }
}
