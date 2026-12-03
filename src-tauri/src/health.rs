use crate::evidence::{Observation, RecommendationPage};
use serde_json::Value;

#[derive(Default)]
pub struct Health {
    pub system_score: Option<u32>,
    pub storage_score: Option<u32>,
    pub observations: Vec<Observation>,
}

pub fn review(checks: &[(String, bool, String)]) -> Health {
    let get = |key: &str| {
        checks
            .iter()
            .find(|(name, _, _)| name == key)
            .map(|(_, ok, output)| (*ok, output.as_str()))
    };
    let mut health = Health::default();
    let mut integrity = Vec::new();
    for (key, name, clean, damage) in [
        (
            "sfc",
            "SFC 文件完整性",
            [
                "did not find any integrity violations",
                "未找到任何完整性冲突",
            ],
            ["found integrity violations", "发现了完整性冲突"],
        ),
        (
            "dism",
            "DISM 组件存储",
            [
                "no component store corruption detected",
                "未检测到组件存储损坏",
            ],
            ["the component store is repairable", "组件存储可以修复"],
        ),
    ] {
        let measured = get(key);
        let score = measured.and_then(|(ok, text)| {
            if !ok {
                return None;
            }
            let lower = text.to_lowercase();
            if clean.iter().any(|phrase| lower.contains(phrase)) {
                Some(100)
            } else if damage.iter().any(|phrase| lower.contains(phrase))
                || (key == "dism"
                    && (lower.contains("component store cannot be repaired")
                        || lower.contains("无法修复组件存储")))
            {
                Some(40)
            } else {
                None
            }
        });
        integrity.push(score);
        let (status, evidence) = match (measured, score) {
            (_, Some(100)) => ("正常", "系统工具报告未发现问题".into()),
            (_, Some(_)) => ("警告", "系统工具报告存在完整性或组件问题".into()),
            (Some((false, text)), _) => (
                "未知",
                format!(
                    "工具未成功完成：{}",
                    text.chars().take(260).collect::<String>()
                ),
            ),
            (Some((true, _)), _) => ("未知", "工具结束，未找到可识别的明确结论".into()),
            (None, _) => ("未知", "最近 24 小时内没有该工具的检测结果".into()),
        };
        health.observations.push(Observation {
            name,
            status,
            evidence,
            action: "在系统工具箱查看完整输出",
            destination: RecommendationPage::Toolbox,
        });
    }
    let update = get("update").filter(|(ok, _)| *ok).and_then(|(_, text)| {
        serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).ok()
    });
    let reboot = update.as_ref().and_then(|v| v["reboot_required"].as_bool());
    let pending = update.as_ref().and_then(|v| v["cached_pending"].as_u64());
    let update_score = match (reboot, pending) {
        (Some(true), _) => Some(70),
        (_, Some(n)) if n > 0 => Some(80),
        (Some(false), Some(0)) => Some(100),
        _ => None,
    };
    health.observations.push(Observation {
        name: "Windows 更新本地状态",
        status: match update_score {
            Some(100) => "信息",
            Some(_) => "建议优化",
            None => "未知",
        },
        evidence: format!(
            "更新重启需求 {} · 本机缓存待装软件更新 {} 项。缓存状态可能落后于在线目录。",
            reboot.map_or("未知", |needed| if needed {
                "需要"
            } else {
                "不需要"
            }),
            pending.map_or("未知".into(), |n| n.to_string())
        ),
        action: "在 Windows 更新设置核对最新状态",
        destination: RecommendationPage::Toolbox,
    });
    integrity.push(update_score);
    let known: Vec<_> = integrity.iter().flatten().copied().collect();
    health.system_score = known
        .into_iter()
        .min()
        .filter(|score| *score < 100 || integrity.iter().all(Option::is_some));

    if let Some(disks) = get("storage")
        .filter(|(ok, _)| *ok)
        .and_then(|(_, text)| serde_json::from_str::<Vec<Value>>(text).ok())
    {
        for disk in disks {
            let reported = disk["health"].as_str().unwrap_or("未知");
            let read = disk["reliability"]["ReadErrorsUncorrected"].as_u64();
            let write = disk["reliability"]["WriteErrorsUncorrected"].as_u64();
            let nvme_warning = disk["nvme"]["critical_warning"].as_u64();
            let abnormal = matches!(
                reported.to_ascii_lowercase().as_str(),
                "warning" | "unhealthy"
            ) || read
                .into_iter()
                .chain(write)
                .chain(nvme_warning)
                .any(|n| n > 0);
            if abnormal {
                health.storage_score = Some(65);
            }
            health.observations.push(Observation {
                name: "物理盘健康与可靠性",
                status: if abnormal {
                    "警告"
                } else if read.is_some() || write.is_some() || nvme_warning.is_some() {
                    "信息"
                } else {
                    "未知"
                },
                evidence: format!(
                    "{} · Windows 健康状态 {reported} · 累计不可纠正读 / 写错误 {} / {}{}",
                    disk["name"].as_str().unwrap_or("未知设备"),
                    read.map_or("未知".into(), |n| n.to_string()),
                    write.map_or("未知".into(), |n| n.to_string()),
                    nvme_warning.map_or_else(String::new, |mask| format!(
                        " · NVMe 警告位 0x{mask:02X} · 累计媒体错误 {}",
                        disk["nvme"]["media_errors"].as_str().unwrap_or("未知")
                    ))
                ),
                action: "在硬件监控查看存储提供方结果",
                destination: RecommendationPage::Hardware,
            });
        }
    } else {
        health.observations.push(Observation {
            name: "物理盘健康与可靠性",
            status: "未知",
            evidence: "最近 24 小时内没有成功读取 Windows Storage 结果".into(),
            action: "在硬件监控读取磁盘健康",
            destination: RecommendationPage::Hardware,
        });
    }
    if let Some((true, output)) = get("power") {
        health.observations.push(Observation {
            name: "当前电源策略",
            status: "信息",
            evidence: output.trim().chars().take(260).collect(),
            action: "在系统工具箱刷新电源计划",
            destination: RecommendationPage::Toolbox,
        });
    }
    if let Some(values) = get("startup")
        .filter(|(ok, _)| *ok)
        .and_then(|(_, text)| serde_json::from_str::<Value>(text).ok())
    {
        health.observations.push(Observation {
            name: "启动项发布者与签名",
            status: "信息",
            evidence: format!(
                "已检查 {} / {} 个启动项，{} 个签名未通过或未发现，{} 个未读取到签名发布者",
                values["inspected"], values["total"], values["unverified"], values["no_publisher"]
            ),
            action: "在启动项管理查看本机签名证据并核对用途",
            destination: RecommendationPage::Startup,
        });
    }
    health
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_checks_and_stale_or_missing_evidence_cannot_grant_full_score() {
        let update = (
            "update".into(),
            true,
            r#"{"reboot_required":false,"cached_pending":0}"#.into(),
        );
        assert_eq!(review(std::slice::from_ref(&update)).system_score, None);
        assert_eq!(
            review(&[
                update.clone(),
                (
                    "sfc".into(),
                    false,
                    "did not find any integrity violations".into()
                )
            ])
            .system_score,
            None
        );
        assert_eq!(
            review(&[
                update.clone(),
                (
                    "sfc".into(),
                    true,
                    "Windows Resource Protection did not find any integrity violations.".into()
                ),
                (
                    "dism".into(),
                    true,
                    "No component store corruption detected.".into()
                )
            ])
            .system_score,
            Some(100)
        );
        assert_eq!(
            review(&[("update".into(), true, r#"{"reboot_required":true}"#.into())]).system_score,
            Some(70)
        );
    }
}
