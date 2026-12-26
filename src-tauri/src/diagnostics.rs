use crate::evidence::{Observation, RecommendationPage};
use serde::Serialize;

pub mod progress;

#[derive(Default)]
pub struct Extra {
    pub sustained_disk: bool,
    pub storage_score: Option<u32>,
    pub system_score: Option<u32>,
    pub observations: Vec<Observation>,
}

#[derive(Serialize)]
pub struct Finding {
    name: &'static str,
    weight: u32,
    score: Option<u32>,
    status: &'static str,
    evidence: String,
    action: &'static str,
    destination: RecommendationPage,
    risk: &'static str,
    reversible: bool,
}

#[derive(Serialize)]
pub struct Report {
    score: Option<u32>,
    coverage: u32,
    findings: Vec<Finding>,
    observations: Vec<Observation>,
}

fn finding(
    name: &'static str,
    weight: u32,
    score: Option<u32>,
    evidence: String,
    action: &'static str,
    destination: RecommendationPage,
) -> Finding {
    let status = match score {
        None => "未知",
        Some(0..=49) => "严重",
        Some(50..=74) => "警告",
        Some(75..=94) => "建议优化",
        Some(_) => "正常",
    };
    Finding {
        name,
        weight,
        score,
        status,
        evidence,
        action,
        destination,
        risk: "低（仅检查）",
        reversible: true,
    }
}

pub fn recent_cpu(samples: &[(u64, f32)], at: u64) -> &[(u64, f32)] {
    match samples.last() {
        Some((time, _)) if *time <= at && at - *time <= 7_000 => samples,
        _ => &[],
    }
}

pub fn evaluate(
    samples: &[(u64, f32)],
    memory: Option<f64>,
    commit: Option<f64>,
    disk: Option<f64>,
    invalid_startups: Option<usize>,
    extra: Extra,
) -> Report {
    let eligible: Vec<_> = samples.last().map_or_else(Vec::new, |last| {
        samples
            .iter()
            .filter(|sample| last.0.saturating_sub(sample.0) <= 40_000)
            .collect()
    });
    let tail = || eligible.iter().rev().copied();
    let high = crate::evidence::continuous_span(
        tail()
            .take_while(|sample| sample.1 >= 85.0)
            .map(|sample| sample.0),
        6,
        7_000,
    );
    let coverage = crate::evidence::continuous_span(tail().map(|sample| sample.0), 6, 7_000);
    let cpu = high.map(|_| 55).or_else(|| coverage.map(|_| 100));
    let mem = memory.into_iter().chain(commit).reduce(f64::max).map(|n| {
        if n >= 95.0 {
            45
        } else if n >= 85.0 {
            70
        } else {
            100
        }
    });
    let storage = disk
        .map(|n| {
            if n < 5.0 {
                45
            } else if n < 15.0 {
                75
            } else {
                100
            }
        })
        .into_iter()
        .chain(extra.sustained_disk.then_some(65))
        .chain(extra.storage_score)
        .min();
    let startup = invalid_startups.map(|n| 100_u32.saturating_sub((n.min(10) as u32) * 10));
    let (disk_action, disk_destination) = if extra.storage_score.is_some() {
        ("核对物理盘健康状态和备份", RecommendationPage::Hardware)
    } else if disk.is_some_and(|free| free < 5.0) {
        ("查看空间占用和可清理文件", RecommendationPage::Cleaner)
    } else if extra.sustained_disk {
        ("查看卷活动和进程读写", RecommendationPage::Hardware)
    } else if disk.is_some_and(|free| free < 15.0) {
        ("检查系统卷可用空间", RecommendationPage::Hardware)
    } else {
        ("查看卷容量和磁盘活动", RecommendationPage::Hardware)
    };
    let findings = vec![
        finding(
            "CPU",
            20,
            cpu,
            if let Some(span) = high {
                format!("整机 CPU 连续 {} 秒 ≥85%，扣 45 分", span / 1000)
            } else if coverage.is_some() {
                "最近的连续采样中，整机 CPU 未持续 30 秒达到 85%".into()
            } else {
                "需要最近至少 30 秒连续采样，暂停或采样中断后需重新积累".into()
            },
            "查看高占用进程",
            RecommendationPage::Processes,
        ),
        finding(
            "内存",
            25,
            mem,
            format!(
                "物理内存已用 {}，内存提交 {}；任一 ≥85% 扣 30 分，≥95% 扣 55 分",
                memory.map_or("N/A".into(), |n| format!("{n:.1}%")),
                commit.map_or("N/A".into(), |n| format!("{n:.1}%"))
            ),
            "检查高内存占用进程",
            RecommendationPage::MemoryProcesses,
        ),
        finding(
            "磁盘",
            20,
            storage,
            format!(
                "{}{}{}",
                disk.map_or("系统卷未采集".into(), |n| {
                    format!("系统卷可用 {n:.1}%；低于 15% 扣 25 分，低于 5% 扣 55 分")
                }),
                if extra.sustained_disk {
                    "。持续高活动限制为 65 分"
                } else {
                    ""
                },
                if extra.storage_score.is_some() {
                    "。物理盘告警限制为 65 分"
                } else {
                    ""
                }
            ),
            disk_action,
            disk_destination,
        ),
        finding(
            "启动项",
            15,
            startup,
            invalid_startups.map_or("已启用项目的执行目标证据不足".into(), |n| {
                format!("已启用项目有 {n} 个明确失效路径，每项扣 10 分")
            }),
            "核对启动项来源",
            RecommendationPage::Startup,
        ),
        finding(
            "系统健康",
            20,
            extra.system_score,
            "采用近 24 小时明确结论中的最低分。SFC、DISM 和本地更新状态均为正常时可得满分。".into(),
            "在工具箱运行个别检查",
            RecommendationPage::Toolbox,
        ),
    ];
    let coverage: u32 = findings
        .iter()
        .filter(|f| f.score.is_some())
        .map(|f| f.weight)
        .sum();
    let weighted: u32 = findings
        .iter()
        .filter_map(|f| f.score.map(|score| score * f.weight))
        .sum();
    Report {
        score: (coverage != 0).then(|| (weighted + coverage / 2) / coverage),
        coverage,
        findings,
        observations: extra.observations,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_and_future_cpu_series_do_not_contribute_to_a_new_report() {
        let samples: Vec<_> = (0..=6).map(|i| (i * 5000, 90.0)).collect();
        assert_eq!(recent_cpu(&samples, 37_000), samples.as_slice());
        assert!(recent_cpu(&samples, 37_001).is_empty());
        assert!(recent_cpu(&samples, 29_999).is_empty());
        assert!(recent_cpu(&[], 10_000).is_empty());
    }

    #[test]
    fn disk_recommendation_distinguishes_free_space_and_hardware_health() {
        let evaluate_disk = |storage_score| {
            evaluate(
                &[],
                None,
                None,
                Some(4.0),
                None,
                Extra {
                    storage_score,
                    ..Extra::default()
                },
            )
            .findings
            .into_iter()
            .find(|item| item.name == "磁盘")
            .unwrap()
        };
        assert!(matches!(
            evaluate_disk(None).destination,
            RecommendationPage::Cleaner
        ));
        assert!(matches!(
            evaluate_disk(Some(65)).destination,
            RecommendationPage::Hardware
        ));
    }

    #[test]
    fn unknown_dimensions_do_not_inflate_score() {
        let report = evaluate(
            &[(1000, 100.0)],
            Some(90.0),
            None,
            None,
            None,
            Extra::default(),
        );
        assert_eq!(report.coverage, 25);
        assert_eq!(report.score, Some(70));
        assert_eq!(
            evaluate(&[], None, None, None, None, Extra::default()).score,
            None
        );
        assert_eq!(
            evaluate(&[], Some(50.0), Some(98.0), None, None, Extra::default()).score,
            Some(45)
        );
    }

    #[test]
    fn sustained_high_cpu_requires_continuity() {
        let samples: Vec<_> = (0..=6).map(|i| (i * 5000, 90.0)).collect();
        assert_eq!(
            evaluate(&samples, None, None, None, None, Extra::default()).score,
            Some(55)
        );
        assert_eq!(
            evaluate(&samples[1..], None, None, None, None, Extra::default()).score,
            None
        );
        let mut interrupted = samples;
        interrupted.pop();
        interrupted.push((40_000, 90.0));
        assert_eq!(
            evaluate(&interrupted, None, None, None, None, Extra::default()).score,
            None
        );
        let mut preceded = vec![(0, 20.0)];
        preceded.extend((1..=7).map(|step| (step * 5000, 90.0)));
        assert_eq!(
            evaluate(&preceded[..7], None, None, None, None, Extra::default()).score,
            Some(100)
        );
        assert_eq!(
            evaluate(&preceded, None, None, None, None, Extra::default()).score,
            Some(55)
        );
        preceded.push((40_000, 16.0));
        assert_eq!(
            evaluate(&preceded, None, None, None, None, Extra::default()).score,
            Some(100)
        );
    }
}
