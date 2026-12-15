//! The sidecar's CLIPRDR static channel (#7518): IronRDP's [`CliprdrClient`]
//! behind one inbound fix-up.
//!
//! A File Contents Request ([MS-RDPECLIP] 2.2.5.3) may carry a `clipDataId`, the
//! lock whose File Stream data must serve it. The field only means something
//! when both peers set `CB_CAN_LOCK_CLIPDATA` in their General Capability Set
//! (2.2.2.1.1.1); without that, no lock can exist (3.1.5.3.1 lets only a
//! locking-capable peer send a Lock Clipboard Data PDU).
//!
//! xrdp's chansrv (0.10) always sends the field, set to 0, and never locks.
//! `ironrdp-cliprdr` 0.9.0 served a request for an unknown lock from the
//! current file list; 0.9.1 (IronRDP#2267) answers it with `CB_RESPONSE_FAIL`
//! without asking the backend. Every paste of a shared-folder file on an xrdp
//! server then read as an empty file (RDP-16, `crates/core/tests/rdp.rs`).
//!
//! The sidecar never negotiates locking, so [`SidecarCliprdr`] drops the
//! `clipDataId` of an incoming File Contents Request unless locking was
//! negotiated, before IronRDP decodes it. The request is then served from the
//! file list the sidecar offered, as MS-RDPECLIP 3.1.5.4.6 requires for a
//! request without the field. Every other PDU passes through untouched.
//!
//! The wrapper is registered in place of the bare [`CliprdrClient`]: look it up
//! with `get_svc_processor_mut::<SidecarCliprdr>()`, call the channel's API
//! through `Deref`, and encode its messages with
//! [`SidecarCliprdr::channel_messages`].
//!
//! [MS-RDPECLIP]: https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpeclip/

use std::borrow::Cow;
use std::ops::{Deref, DerefMut};

use ironrdp_cliprdr::backend::CliprdrBackend;
use ironrdp_cliprdr::pdu::ClipboardPdu;
use ironrdp_cliprdr::{Client as CliprdrRole, CliprdrClient, CliprdrSvcMessages};
use ironrdp_core::impl_as_any;
use ironrdp_pdu::gcc::{ChannelName, ChannelOptions};
use ironrdp_pdu::PduResult;
use ironrdp_svc::{
    CompressionCondition, SvcClientProcessor, SvcMessage, SvcProcessor, SvcProcessorMessages,
};

use tracing::trace;

use crate::clipboard::SidecarClipboardBackend;

/// IronRDP's CLIPRDR client channel with the `clipDataId` fix-up (#7518).
#[derive(Debug)]
pub struct SidecarCliprdr {
    inner: CliprdrClient,
}

impl SidecarCliprdr {
    pub fn new(backend: Box<dyn CliprdrBackend>) -> Self {
        Self {
            inner: CliprdrClient::new(backend),
        }
    }

    /// Re-type messages the inner channel built (`initiate_copy`,
    /// `submit_file_contents`, ...) for this channel, which is what the session
    /// looks the channel up by when encoding them.
    pub fn channel_messages(
        messages: CliprdrSvcMessages<CliprdrRole>,
    ) -> SvcProcessorMessages<Self> {
        SvcProcessorMessages::new(Vec::<SvcMessage>::from(messages))
    }

    /// Whether clipboard data locking (`CB_CAN_LOCK_CLIPDATA`) was negotiated.
    fn locking_negotiated(&self) -> bool {
        self.inner
            .downcast_backend::<SidecarClipboardBackend>()
            .is_some_and(SidecarClipboardBackend::clip_data_locking)
    }

    /// `payload` with the `clipDataId` of a File Contents Request dropped when
    /// locking was not negotiated; any other payload, and one that does not
    /// decode (IronRDP then refuses it as before), unchanged.
    fn normalize<'a>(&self, payload: &'a [u8]) -> Cow<'a, [u8]> {
        if payload.get(..2) != Some(&CB_FILECONTENTS_REQUEST.to_le_bytes()[..])
            || self.locking_negotiated()
        {
            return Cow::Borrowed(payload);
        }
        match ironrdp_core::decode::<ClipboardPdu<'_>>(payload) {
            Ok(ClipboardPdu::FileContentsRequest(mut request)) if request.data_id.is_some() => {
                trace!(
                    stream_id = request.stream_id,
                    clip_data_id = ?request.data_id,
                    "dropping the clipDataId of a file-contents request; locking was not negotiated"
                );
                request.data_id = None;
                ironrdp_core::encode_vec(&ClipboardPdu::FileContentsRequest(request))
                    .map_or(Cow::Borrowed(payload), Cow::Owned)
            }
            _ => Cow::Borrowed(payload),
        }
    }
}

/// `msgType` of a File Contents Request ([MS-RDPECLIP] 2.2.1, `CB_FILECONTENTS_REQUEST`).
const CB_FILECONTENTS_REQUEST: u16 = 0x0008;

impl Deref for SidecarCliprdr {
    type Target = CliprdrClient;

    fn deref(&self) -> &CliprdrClient {
        &self.inner
    }
}

impl DerefMut for SidecarCliprdr {
    fn deref_mut(&mut self) -> &mut CliprdrClient {
        &mut self.inner
    }
}

impl_as_any!(SidecarCliprdr);

impl SvcProcessor for SidecarCliprdr {
    fn channel_name(&self) -> ChannelName {
        self.inner.channel_name()
    }

    fn compression_condition(&self) -> CompressionCondition {
        self.inner.compression_condition()
    }

    fn channel_options(&self) -> ChannelOptions {
        self.inner.channel_options()
    }

    fn max_message_size(&self) -> Option<usize> {
        self.inner.max_message_size()
    }

    fn message_context(&self) -> Option<u64> {
        self.inner.message_context()
    }

    fn start(&mut self) -> PduResult<Vec<SvcMessage>> {
        self.inner.start()
    }

    fn process(&mut self, payload: &[u8]) -> PduResult<Vec<SvcMessage>> {
        let payload = self.normalize(payload);
        self.inner.process(&payload)
    }

    fn process_with_context(&mut self, context: u64, payload: &[u8]) -> PduResult<Vec<SvcMessage>> {
        let payload = self.normalize(payload);
        self.inner.process_with_context(context, &payload)
    }
}

impl SvcClientProcessor for SidecarCliprdr {}

#[cfg(test)]
#[path = "cliprdr_channel_tests.rs"]
mod tests;
