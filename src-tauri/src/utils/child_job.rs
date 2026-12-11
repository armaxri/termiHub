//! Ending a child process together with everything it started (#7335).
//!
//! On Unix a child that leads its own process group is ended with one signal
//! to the group. Windows has no such signal: `TerminateProcess` ends one
//! process, and the programs it started live on. Nothing at all ends them
//! when termiHub itself crashes or is killed, because no teardown runs.
//!
//! A Windows **job object** closes both gaps. [`ChildJob`] is a job with
//! `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: every process in it is ended when the
//! last handle to the job is closed. termiHub holds the only handle (it is not
//! inheritable), so the job closes when the owner drops it **or when termiHub
//! dies**, however it dies. Processes a job member starts join the job, so the
//! whole tree goes with it.
//!
//! The job is created after the child was spawned, so a program the child
//! started in the instant before it was assigned is not in the job. Closing
//! that window needs a suspended start, which `std::process::Command` does not
//! offer; the child itself is always covered.
//!
//! [`TreeKill`] is the seam the callers go through, so the choice between "end
//! the job" and "end the process by its id" is plain logic that is tested on
//! every platform ([`end_tree_with`]).

/// Something that can end a child and everything it started.
pub(crate) trait TreeKill: Send + Sync {
    /// End every process of the tree now. `false` when that failed and the
    /// caller must fall back to ending the child by its process id.
    fn kill_tree(&self) -> bool;

    /// The child ended by itself: stop guarding it, so that programs it
    /// started on purpose (an editor, a browser) are not ended when this
    /// value is dropped.
    fn let_go(&self);
}

/// End a child's tree: through `job` when the child has one and it works,
/// otherwise with `by_pid` (the platform's way to end the child by its id).
pub(crate) fn end_tree_with(job: Option<&dyn TreeKill>, by_pid: impl FnOnce()) {
    if job.is_some_and(TreeKill::kill_tree) {
        return;
    }
    by_pid();
}

#[cfg(windows)]
pub(crate) use windows_job::ChildJob;

#[cfg(windows)]
mod windows_job {
    use std::ffi::c_void;
    use std::io;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle};

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    use super::TreeKill;

    /// The exit code of a process ended through its job.
    const KILLED_EXIT_CODE: u32 = 1;

    /// A job object whose processes are ended when it is closed: when this
    /// value is dropped, or when termiHub itself ends. See the
    /// [module docs](super).
    pub(crate) struct ChildJob {
        /// The only handle to the job. Closing it ends the job's processes.
        handle: OwnedHandle,
    }

    impl ChildJob {
        /// A new, empty kill-on-close job.
        pub(crate) fn new() -> io::Result<Self> {
            // SAFETY: both arguments may be null: default security (the handle
            // is then not inheritable, so no child can keep the job open) and
            // no name.
            let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if raw.is_null() {
                return Err(io::Error::last_os_error());
            }
            // SAFETY: `raw` is a valid job handle this function just created
            // and owns; `OwnedHandle` closes it exactly once.
            let handle = unsafe { OwnedHandle::from_raw_handle(raw as RawHandle) };
            let job = Self { handle };
            job.set_limit_flags(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)?;
            Ok(job)
        }

        /// Create a job and put the process `process` into it. `None` (with a
        /// warning naming `what`) when Windows refuses either step: the child
        /// then runs as it did before job objects, reached by its id only.
        pub(crate) fn for_child(process: RawHandle, what: &str) -> Option<Self> {
            let contained = Self::new().and_then(|job| job.assign(process).map(|()| job));
            match contained {
                Ok(job) => Some(job),
                Err(e) => {
                    tracing::warn!(
                        "{what}: no job object ({e}); programs it starts are not ended with it"
                    );
                    None
                }
            }
        }

        /// Put the process `process` (a handle with `PROCESS_SET_QUOTA` and
        /// `PROCESS_TERMINATE` access, as a spawned child's is) into the job.
        pub(crate) fn assign(&self, process: RawHandle) -> io::Result<()> {
            // SAFETY: plain Win32 call on the job handle this value owns and a
            // process handle the caller keeps open for the call.
            let ok = unsafe { AssignProcessToJobObject(self.raw(), process as _) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        /// End every process in the job now.
        pub(crate) fn terminate(&self) -> io::Result<()> {
            // SAFETY: plain Win32 call on the job handle this value owns.
            let ok = unsafe { TerminateJobObject(self.raw(), KILLED_EXIT_CODE) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }

        fn raw(&self) -> windows_sys::Win32::Foundation::HANDLE {
            self.handle.as_raw_handle() as _
        }

        fn set_limit_flags(&self, flags: u32) -> io::Result<()> {
            // SAFETY: the struct is plain data for which all-zero is a valid
            // value ("no limits").
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = flags;
            // SAFETY: `info` outlives the call and the length is its size.
            let ok = unsafe {
                SetInformationJobObject(
                    self.raw(),
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&info).cast::<c_void>(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl TreeKill for ChildJob {
        fn kill_tree(&self) -> bool {
            match self.terminate() {
                Ok(()) => true,
                Err(e) => {
                    tracing::warn!("ending a job object failed ({e}); ending the child by its id");
                    false
                }
            }
        }

        fn let_go(&self) {
            // Without the limit, closing the job no longer ends its processes.
            if let Err(e) = self.set_limit_flags(0) {
                tracing::warn!("releasing a job object failed ({e})");
            }
        }
    }
}

#[cfg(test)]
#[path = "child_job_tests.rs"]
mod tests;
