use std::sync::Mutex;

#[derive(Default, PartialEq)]
enum State {
    #[default]
    Idle,
    Checking,
    Cancelled,
    Saving,
}

#[derive(Default)]
pub struct Coordinator(Mutex<(u64, State)>);

pub struct Run<'a> {
    pub id: u64,
    owner: &'a Coordinator,
}

impl Coordinator {
    pub fn start(&self) -> Result<Run<'_>, String> {
        let mut current = self.0.lock().map_err(crate::error)?;
        if current.1 != State::Idle {
            return Err("已有诊断正在进行，请等待本次检测结束。".into());
        }
        current.0 += 1;
        current.1 = State::Checking;
        Ok(Run {
            id: current.0,
            owner: self,
        })
    }

    pub fn cancel(&self, id: u64) -> bool {
        let mut current = self.0.lock().expect("diagnostic run");
        if current.0 != id || current.1 != State::Checking {
            return false;
        }
        current.1 = State::Cancelled;
        true
    }
}

impl Run<'_> {
    pub fn checking(&self) -> bool {
        self.owner.0.lock().expect("diagnostic run").1 == State::Checking
    }

    // Saving and cancelling compete under the same lock. Once cancellation is
    // acknowledged, this run cannot add a report to history.
    pub fn begin_save(&self) -> bool {
        let mut current = self.owner.0.lock().expect("diagnostic run");
        if current.1 != State::Checking {
            return false;
        }
        current.1 = State::Saving;
        true
    }
}

impl Drop for Run<'_> {
    fn drop(&mut self) {
        self.owner.0.lock().expect("diagnostic run").1 = State::Idle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_scoped_and_excludes_saving() {
        let runs = Coordinator::default();
        let run = runs.start().unwrap();
        let id = run.id;
        assert!(run.checking());
        assert!(runs.start().is_err());
        assert!(runs.cancel(id));
        assert!(!run.checking());
        assert!(!run.begin_save());
        assert!(runs.start().is_err());
        drop(run);
        assert!(!runs.cancel(id));
        let next = runs.start().unwrap();
        assert!(!runs.cancel(id));
        assert!(next.begin_save());
        assert!(!runs.cancel(next.id));
        assert!(runs.start().is_err());
        drop(next);
        assert!(runs.start().is_ok());
    }

    #[test]
    fn cancellation_racing_with_commit_has_only_one_winner() {
        let runs = Coordinator::default();
        for _ in 0..16 {
            let run = runs.start().unwrap();
            std::thread::scope(|s| {
                let cancel = s.spawn(|| runs.cancel(run.id));
                let save = run.begin_save();
                assert_ne!(cancel.join().unwrap(), save);
            });
        }
    }
}
