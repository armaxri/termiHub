//! Tests of the child-tree ending seam (#7335): the portable choice between a
//! job and the process id, and on Windows the job object itself.

use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

/// A job that records what was asked of it; `works` is what `kill_tree` says.
struct FakeJob {
    works: bool,
    kills: AtomicUsize,
    released: AtomicUsize,
}

impl FakeJob {
    fn new(works: bool) -> Self {
        Self {
            works,
            kills: AtomicUsize::new(0),
            released: AtomicUsize::new(0),
        }
    }
}

impl TreeKill for FakeJob {
    fn kill_tree(&self) -> bool {
        self.kills.fetch_add(1, Ordering::SeqCst);
        self.works
    }

    fn let_go(&self) {
        self.released.fetch_add(1, Ordering::SeqCst);
    }
}

#[test]
fn a_child_with_a_job_is_ended_through_the_job_alone() {
    let job = FakeJob::new(true);
    let mut by_pid = 0;
    end_tree_with(Some(&job), || by_pid += 1);
    assert_eq!(job.kills.load(Ordering::SeqCst), 1);
    assert_eq!(by_pid, 0, "the job ended the tree; no second kill by id");
    assert_eq!(job.released.load(Ordering::SeqCst), 0);
}

#[test]
fn a_child_without_a_job_is_ended_by_its_id() {
    let mut by_pid = 0;
    end_tree_with(None, || by_pid += 1);
    assert_eq!(by_pid, 1);
}

#[test]
fn a_job_that_cannot_end_its_tree_falls_back_to_the_id() {
    let job = FakeJob::new(false);
    let mut by_pid = 0;
    end_tree_with(Some(&job), || by_pid += 1);
    assert_eq!(job.kills.load(Ordering::SeqCst), 1);
    assert_eq!(by_pid, 1);
}

#[cfg(windows)]
mod windows {
    use std::io::Read;
    use std::os::windows::io::AsRawHandle;
    use std::process::{Child, Command, Stdio};
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    use super::super::{ChildJob, TreeKill};

    /// `ping` for about `seconds` seconds: a console program every Windows has.
    fn ping(seconds: u32) -> Command {
        let mut command = Command::new("ping");
        command
            .args(["-n", &seconds.to_string(), "127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }

    /// Whether `child` ended within `within`.
    fn ended(child: &mut Child, within: Duration) -> bool {
        let deadline = Instant::now() + within;
        loop {
            if matches!(child.try_wait(), Ok(Some(_))) {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// A shell whose second `ping` (the grandchild) writes to the piped
    /// stdout. The first one only spends a second, so the grandchild is
    /// started after the shell was put into the job. Returns the shell and a
    /// receiver that yields once every holder of the pipe has ended.
    fn shell_with_a_grandchild(job: &ChildJob) -> (Child, mpsc::Receiver<()>) {
        let mut shell = Command::new("cmd")
            .args(["/c", "ping -n 2 127.0.0.1 >NUL & ping -n 60 127.0.0.1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("cmd starts");
        job.assign(shell.as_raw_handle()).expect("assign the shell");
        let mut stdout = shell.stdout.take().expect("piped stdout");
        // The grandchild's first output: it runs, inside the job.
        let mut first = [0u8; 1];
        stdout
            .read_exact(&mut first)
            .expect("the grandchild prints");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let mut rest = Vec::new();
            let _ = stdout.read_to_end(&mut rest);
            let _ = tx.send(());
        });
        (shell, rx)
    }

    #[test]
    fn a_child_in_the_job_dies_when_the_job_is_closed() {
        let mut child = ping(60).spawn().expect("ping starts");
        let job = ChildJob::new().expect("create a job");
        job.assign(child.as_raw_handle()).expect("assign the child");
        assert!(
            !ended(&mut child, Duration::from_millis(500)),
            "assigning must not end the child"
        );

        // What happens when termiHub dies: its only handle to the job closes.
        drop(job);

        assert!(
            ended(&mut child, Duration::from_secs(10)),
            "the child outlived its closed job"
        );
    }

    #[test]
    fn closing_the_job_also_ends_what_the_child_started() {
        let job = ChildJob::new().expect("create a job");
        let (mut shell, pipe_closed) = shell_with_a_grandchild(&job);

        drop(job);

        assert!(
            ended(&mut shell, Duration::from_secs(10)),
            "the shell lives"
        );
        // The grandchild held the pipe: it is closed only once that ended too
        // (left alone, it would run for a minute).
        pipe_closed
            .recv_timeout(Duration::from_secs(10))
            .expect("the grandchild outlived the closed job");
    }

    #[test]
    fn terminate_ends_the_whole_tree_at_once() {
        let job = ChildJob::new().expect("create a job");
        let (mut shell, pipe_closed) = shell_with_a_grandchild(&job);

        assert!(job.kill_tree());

        assert!(
            ended(&mut shell, Duration::from_secs(10)),
            "the shell lives"
        );
        pipe_closed
            .recv_timeout(Duration::from_secs(10))
            .expect("the grandchild outlived the terminated job");
    }

    #[test]
    fn a_released_job_leaves_its_processes_running_when_closed() {
        let mut child = ping(8).spawn().expect("ping starts");
        let job = ChildJob::new().expect("create a job");
        job.assign(child.as_raw_handle()).expect("assign the child");

        job.let_go();
        drop(job);

        assert!(
            !ended(&mut child, Duration::from_secs(2)),
            "a released job must not end its processes"
        );
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn for_child_contains_a_spawned_child() {
        let mut child = ping(60).spawn().expect("ping starts");
        let job = ChildJob::for_child(child.as_raw_handle(), "test child").expect("a job");
        drop(job);
        assert!(ended(&mut child, Duration::from_secs(10)));
    }
}
