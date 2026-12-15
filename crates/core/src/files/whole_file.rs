//! The size contract of the whole-file methods `connection.files.read` and
//! `connection.files.write` (#7663).
//!
//! A whole file crosses the agent link base64-encoded in **one** JSON-RPC
//! line, and both ends cap a line: the agent refuses a request line over
//! [`MAX_AGENT_REQUEST_LINE_BYTES`], the desktop drops the whole agent
//! connection on a reply line over
//! [`MAX_LINE_LEN`](crate::ipc::ndjson::MAX_LINE_LEN). So:
//!
//! - a whole-file read answers at most [`MAX_WHOLE_FILE_READ_BYTES`]; the
//!   agent refuses a larger file as [`FileError::TooLarge`];
//! - a whole-file write carries at most [`MAX_WHOLE_FILE_WRITE_BYTES`]; the
//!   desktop never sends a larger one, and the agent refuses it.
//!
//! Anything larger moves through the ranged methods (`read_range` /
//! `write_range`): [`read_in_ranges`] and `write_in_ranges` (with the
//! `local-transfer` feature) do that for a caller that wants the whole file
//! at once.

#[cfg(feature = "local-transfer")]
use super::partial::remote_partial_path;
#[cfg(feature = "local-transfer")]
use super::transfer::ranged::RangedTransferTarget;
#[cfg(feature = "local-transfer")]
use super::ReplacePlan;
use super::{check_read_size, RangedFileAccess, MAX_RANGE_BYTES};
use crate::errors::FileError;

/// The agent's cap on one incoming request line: 1 MiB.
pub const MAX_AGENT_REQUEST_LINE_BYTES: usize = 1_048_576;

/// The largest file a whole-file read answers: 8 MiB. Its base64 reply
/// (about 10.7 MiB) stays well under the desktop's 16 MiB line cap.
pub const MAX_WHOLE_FILE_READ_BYTES: u64 = 8 * 1024 * 1024;

/// The largest file a whole-file write carries: 640 KiB. Its base64 form
/// (about 853 KiB) leaves room in the agent's 1 MiB request line for the
/// path and the JSON envelope.
pub const MAX_WHOLE_FILE_WRITE_BYTES: u64 = 640 * 1024;

/// Refuse a whole-file read of `size` bytes over [`MAX_WHOLE_FILE_READ_BYTES`].
pub fn check_whole_file_read(size: u64) -> Result<(), FileError> {
    if size > MAX_WHOLE_FILE_READ_BYTES {
        Err(FileError::TooLarge {
            size,
            limit: MAX_WHOLE_FILE_READ_BYTES,
        })
    } else {
        Ok(())
    }
}

/// Refuse a whole-file write of `size` bytes over [`MAX_WHOLE_FILE_WRITE_BYTES`].
pub fn check_whole_file_write(size: u64) -> Result<(), FileError> {
    if size > MAX_WHOLE_FILE_WRITE_BYTES {
        Err(FileError::TooLarge {
            size,
            limit: MAX_WHOLE_FILE_WRITE_BYTES,
        })
    } else {
        Ok(())
    }
}

/// Read all of `path` through ranged slices of [`MAX_RANGE_BYTES`], up to the
/// shared [`MAX_REMOTE_READ_BYTES`](super::MAX_REMOTE_READ_BYTES) cap: a
/// file that is, or grows, past it fails as [`FileError::TooLarge`].
pub async fn read_in_ranges<R>(ranged: &R, path: &str) -> Result<Vec<u8>, FileError>
where
    R: RangedFileAccess + ?Sized,
{
    let mut data = Vec::new();
    loop {
        let offset = data.len() as u64;
        let slice = ranged.read_range(path, offset, MAX_RANGE_BYTES).await?;
        let short = slice.len() < MAX_RANGE_BYTES as usize;
        data.extend_from_slice(&slice);
        check_read_size(data.len() as u64)?;
        if short {
            return Ok(data);
        }
    }
}

/// A tag telling this write's partial apart from another writer's.
#[cfg(feature = "local-transfer")]
fn partial_tag() -> String {
    use rand::Rng;
    format!("w{:08x}", rand::thread_rng().gen::<u32>())
}

/// Write all of `data` to `path` through ranged slices of
/// [`MAX_RANGE_BYTES`].
///
/// Where the far side can move a file over `path` in one step
/// ([`RangedTransferTarget::plan_replace`]) the slices go to a hidden partial
/// sibling, moved over `path` once every byte has arrived: a failure leaves
/// the file that was there untouched and the partial is removed. Otherwise
/// (a symbolic link, a file with another hard link, a far side that cannot
/// rename over a file) the slices are written in place, as a queued upload
/// does.
#[cfg(feature = "local-transfer")]
pub async fn write_in_ranges<T>(target: &T, path: &str, data: &[u8]) -> Result<(), FileError>
where
    T: RangedTransferTarget + ?Sized,
{
    let partial = remote_partial_path(path, &partial_tag());
    match target.plan_replace(path, &partial).await {
        Ok(ReplacePlan::Staged) => {
            let written = match write_slices(target, &partial, data).await {
                Ok(()) => target.replace(&partial, path).await,
                Err(e) => Err(e),
            };
            if written.is_err() {
                let _ = target.remove_file(&partial).await;
            }
            written
        }
        Ok(ReplacePlan::InPlace { .. }) | Err(FileError::NotSupported) => {
            write_slices(target, path, data).await
        }
        Err(e) => Err(e),
    }
}

/// Write `data` to `path` from offset 0, one slice at a time.
#[cfg(feature = "local-transfer")]
async fn write_slices<T>(target: &T, path: &str, data: &[u8]) -> Result<(), FileError>
where
    T: RangedFileAccess + ?Sized,
{
    if data.is_empty() {
        return target.write_range(path, 0, &[]).await;
    }
    let mut offset = 0u64;
    for slice in data.chunks(MAX_RANGE_BYTES as usize) {
        target.write_range(path, offset, slice).await?;
        offset += slice.len() as u64;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A whole-file read at the cap encodes to a reply line under the
    /// desktop's line cap, with room to spare.
    #[test]
    fn a_read_at_the_cap_fits_one_desktop_line() {
        let encoded = MAX_WHOLE_FILE_READ_BYTES.div_ceil(3) * 4;
        // The JSON envelope: id, size, quoting.
        let line = encoded + 256;
        assert!(line < crate::ipc::ndjson::MAX_LINE_LEN as u64 * 3 / 4);
    }

    /// A whole-file write at the cap encodes to a request line under the
    /// agent's line cap, leaving room for a long, escaped path.
    #[test]
    fn a_write_at_the_cap_fits_one_agent_line() {
        let encoded = MAX_WHOLE_FILE_WRITE_BYTES.div_ceil(3) * 4;
        let room = MAX_AGENT_REQUEST_LINE_BYTES as u64 - encoded;
        assert!(room > 64 * 1024, "{room} bytes left for the path");
    }

    #[test]
    fn checks_refuse_only_past_the_cap() {
        assert!(check_whole_file_read(MAX_WHOLE_FILE_READ_BYTES).is_ok());
        assert!(matches!(
            check_whole_file_read(MAX_WHOLE_FILE_READ_BYTES + 1),
            Err(FileError::TooLarge { .. })
        ));
        assert!(check_whole_file_write(MAX_WHOLE_FILE_WRITE_BYTES).is_ok());
        assert!(matches!(
            check_whole_file_write(MAX_WHOLE_FILE_WRITE_BYTES + 1),
            Err(FileError::TooLarge { .. })
        ));
    }
}
