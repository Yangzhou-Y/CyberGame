use super::{ScheduledAction, ScheduledStartup, ScheduledStartupTask, ScheduledTrigger};
use windows::{
    Win32::{
        Foundation::VARIANT_BOOL,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize,
            },
            TaskScheduler::*,
            Variant::VARIANT,
        },
    },
    core::{BSTR, Interface, Result},
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub(super) fn read() -> std::result::Result<ScheduledStartup, String> {
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok() }.map_err(|e| e.to_string())?;
    let _apartment = Apartment;
    let mut result = ScheduledStartup {
        tasks: Vec::new(),
        incomplete: false,
        source: None,
    };
    let root = root_folder().map_err(|e| e.to_string())?;
    let mut folders = vec![root];
    let mut readable = false;
    while let Some(folder) = folders.pop() {
        match unsafe {
            folder
                .GetTasks(TASK_ENUM_HIDDEN.0)
                .and_then(|tasks| Ok((tasks.Count()?, tasks)))
        } {
            Ok((count, tasks)) => {
                readable = true;
                for index in 1..=count {
                    match unsafe { tasks.get_Item(&VARIANT::from(index)) }.and_then(read_task) {
                        Ok(Some(task)) => result.tasks.push(task),
                        Ok(None) => {}
                        Err(_) => result.incomplete = true,
                    }
                }
            }
            Err(_) => result.incomplete = true,
        }
        match unsafe {
            folder
                .GetFolders(0)
                .and_then(|children| Ok((children.Count()?, children)))
        } {
            Ok((count, children)) => {
                for index in (1..=count).rev() {
                    match unsafe { children.get_Item(&VARIANT::from(index)) } {
                        Ok(child) => folders.push(child),
                        Err(_) => result.incomplete = true,
                    }
                }
            }
            Err(_) => result.incomplete = true,
        }
    }
    if !readable {
        return Err("无法枚举任何 Windows 计划任务文件夹".into());
    }
    result
        .tasks
        .sort_by(|a, b| (&a.path, &a.name).cmp(&(&b.path, &b.name)));
    result.source = Some("task_scheduler");
    Ok(result)
}

fn root_folder() -> Result<ITaskFolder> {
    unsafe {
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)?;
        let local = VARIANT::default();
        service.Connect(&local, &local, &local, &local)?;
        service.GetFolder(&BSTR::from("\\"))
    }
}

fn read_task(task: IRegisteredTask) -> Result<Option<ScheduledStartupTask>> {
    unsafe {
        let definition = task.Definition()?;
        let collection = definition.Triggers()?;
        let mut count = 0;
        collection.Count(&mut count)?;
        let mut triggers = Vec::new();
        for index in 1..=count {
            let trigger = collection.get_Item(index)?;
            let mut kind = TASK_TRIGGER_TYPE2::default();
            trigger.Type(&mut kind)?;
            let kind = match kind {
                TASK_TRIGGER_BOOT => "boot",
                TASK_TRIGGER_LOGON => "logon",
                _ => continue,
            };
            let mut enabled = VARIANT_BOOL::default();
            triggers.push(ScheduledTrigger {
                kind: kind.into(),
                enabled: trigger
                    .Enabled(&mut enabled)
                    .ok()
                    .map(|_| enabled.as_bool()),
            });
        }
        if triggers.is_empty() {
            return Ok(None);
        }
        let collection = definition.Actions()?;
        collection.Count(&mut count)?;
        let actions = (1..=count)
            .map(|index| read_action(collection.get_Item(index)?))
            .collect::<Result<Vec<_>>>()?;
        let full_path = task.Path()?.to_string();
        let path = full_path
            .rfind('\\')
            .map_or(String::new(), |index| full_path[..=index].to_owned());
        let state = match task.State().ok() {
            Some(TASK_STATE_DISABLED) => "Disabled",
            Some(TASK_STATE_QUEUED) => "Queued",
            Some(TASK_STATE_READY) => "Ready",
            Some(TASK_STATE_RUNNING) => "Running",
            _ => "Unknown",
        };
        Ok(Some(ScheduledStartupTask {
            name: task.Name()?.to_string(),
            path,
            state: state.into(),
            enabled: task.Enabled().ok().map(|enabled| enabled.as_bool()),
            triggers,
            actions,
        }))
    }
}

fn read_action(action: IAction) -> Result<ScheduledAction> {
    unsafe {
        let mut kind = TASK_ACTION_TYPE::default();
        action.Type(&mut kind)?;
        let mut result = ScheduledAction {
            kind: "other".into(),
            execute: None,
            working_directory: None,
            class_id: None,
            executable: None,
            exists: None,
            signature: None,
        };
        match kind {
            TASK_ACTION_EXEC => {
                let exec = action.cast::<IExecAction>()?;
                let mut path = BSTR::new();
                exec.Path(&mut path)?;
                result.kind = "exec".into();
                result.execute = Some(path.to_string());
                let mut directory = BSTR::new();
                if exec.WorkingDirectory(&mut directory).is_ok() && !directory.is_empty() {
                    result.working_directory = Some(directory.to_string());
                }
            }
            TASK_ACTION_COM_HANDLER => {
                let handler = action.cast::<IComHandlerAction>()?;
                let mut class = BSTR::new();
                handler.ClassId(&mut class)?;
                result.kind = "com_handler".into();
                result.class_id = Some(class.to_string());
            }
            _ => {}
        }
        Ok(result)
    }
}
