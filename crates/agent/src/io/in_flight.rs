//! Which notifications may be written while requests are in flight (#7301,
//! #7343, #7344).
//!
//! The transport loop runs independent requests side by side (see
//! [`request_lanes`](super::request_lanes)). A request can take minutes — a
//! `connection.create` waiting for the user's one-time code — and nothing
//! that request does not concern may wait for it: not the output of another
//! terminal, not the data of a port-forward stream (a VNC or RDP session
//! tunnelled through the agent), not a monitoring sample or a tool event.
//!
//! [`InFlight`] decides what goes out while requests run. The contract:
//!
//! - **A request holds the notifications of the resources it names.** A
//!   resource is a session (`session_id`), a forward stream (`stream_id`), a
//!   monitored host (`host`) or a tool run (`runId`): the id fields of
//!   [`RESOURCE_FIELDS`], read from the top level of the request's params. A
//!   notification carrying one of those ids waits for that request's
//!   response. An attach's replayed buffer so still follows the attach
//!   response, a forward stream's first bytes its `agent.forward.connect`
//!   response, and a tool run's events its `tool.start` response.
//! - **A `connection.create` holds the session it brings up:** every session
//!   that did not exist when it started and that no request has named since.
//!   Its response names the new session, which then stops being new to the
//!   other creates still in flight.
//! - **Each resource keeps its order.** Once one notification of a resource
//!   is held, every later one of that resource is held behind it; they are
//!   written, in order, right after the response and before anything the
//!   resource emits later.
//! - **Everything else flows.** A notification that names a resource no
//!   request in flight concerns is written at once, whatever its method: a
//!   session's output, exit, error or state change, forward data, monitoring
//!   data, tool events.
//! - **A notification that names no resource** (the agent's own notices)
//!   waits for the responses of the requests that were in flight when it was
//!   emitted, and for those only: requests started later do not hold it.
//! - **A request this module cannot read** (not a JSON-RPC object with
//!   by-name params, or a resource id that is not a string) and the two
//!   requests that concern the whole agent (`initialize`, `agent.shutdown`)
//!   hold every notification. The loop runs such a request alone.
//!
//! Why no desktop needs to know which loop it talks to: a notification that
//! flows was not caused by a request in flight — a request names the
//! resources it acts on — so it was emitted at a moment unrelated to those
//! requests. An agent of any version writes such a notification ahead of a
//! response whenever it was emitted just before the request arrived. Every
//! sequence written here is therefore one an older agent could write too.

use std::collections::{BTreeMap, HashMap, HashSet};

use jsonrpsee::types::Request;
use serde::Deserialize;

use crate::protocol::messages::JsonRpcNotification;
use crate::protocol::methods as pm;
use crate::protocol::methods::{AGENT_SHUTDOWN, CONNECTION_CREATE, INITIALIZE, TOOL_RUN};

/// The top-level params fields that name a resource, in lane order: a
/// request that names several is ordered with the first.
pub(super) const RESOURCE_FIELDS: [&str; 4] = ["session_id", "stream_id", "host", "runId"];

/// The field of [`RESOURCE_FIELDS`] that names a session.
const SESSION_FIELD: &str = RESOURCE_FIELDS[0];

/// One resource: the params field that names it and its id.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct ResourceKey {
    field: &'static str,
    id: String,
}

impl ResourceKey {
    fn session_id(&self) -> Option<&str> {
        (self.field == SESSION_FIELD).then_some(self.id.as_str())
    }
}

/// The top-level params field that names the connection a file or process
/// request works on. Absent (or `null`) for the agent host itself.
const CONNECTION_FIELD: &str = "connection_id";

/// The field that names an agent-hosted tunnel.
const TUNNEL_FIELD: &str = "tunnelId";

/// The fields that name an agent-hosted service instance: `service.*` calls
/// it `instanceId`, `embedded_server.*` calls the same id `serverId`.
const SERVICE_FIELDS: [&str; 2] = ["instanceId", "serverId"];

/// The id a session-less request carries in one of the lane fields.
#[derive(Debug, Default, PartialEq, Eq)]
enum LaneId {
    /// The field is absent or `null`.
    #[default]
    Absent,
    Id(String),
    /// Not a string: the request is not sorted by it.
    Unreadable,
}

impl<'de> Deserialize<'de> for LaneId {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // A line is at most 1 MiB, which bounds a value that is not an id.
        Ok(match serde_json::Value::deserialize(deserializer)? {
            serde_json::Value::String(id) => LaneId::Id(id),
            serde_json::Value::Null => LaneId::Absent,
            _ => LaneId::Unreadable,
        })
    }
}

/// A request's by-name params, of which only the resource ids matter here.
#[derive(Default)]
struct PeekParams {
    keys: Vec<ResourceKey>,
    /// [`CONNECTION_FIELD`].
    connection: LaneId,
    /// [`TUNNEL_FIELD`].
    tunnel: LaneId,
    /// The first of [`SERVICE_FIELDS`] the request carries.
    service: LaneId,
}

impl<'de> Deserialize<'de> for PeekParams {
    /// Reads an object only. Positional params (an array) are refused: serde
    /// would otherwise take the first element for a resource id, whatever it
    /// is. A resource id that is neither a string nor `null` is refused too.
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ByName;

        impl<'de> serde::de::Visitor<'de> for ByName {
            type Value = PeekParams;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("by-name params")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut map: A,
            ) -> Result<PeekParams, A::Error> {
                let mut params = PeekParams::default();
                // The position in SERVICE_FIELDS of the field `service` holds.
                let mut service_field = SERVICE_FIELDS.len();
                while let Some(name) = map.next_key::<std::borrow::Cow<'de, str>>()? {
                    if let Some(field) = RESOURCE_FIELDS.iter().find(|field| **field == name) {
                        if let Some(id) = map.next_value::<Option<String>>()? {
                            params.keys.push(ResourceKey { field, id });
                        }
                    } else if name == CONNECTION_FIELD {
                        params.connection = map.next_value()?;
                    } else if name == TUNNEL_FIELD {
                        params.tunnel = map.next_value()?;
                    } else if let Some(position) =
                        SERVICE_FIELDS.iter().position(|field| *field == name)
                    {
                        let id: LaneId = map.next_value()?;
                        if position < service_field && id != LaneId::Absent {
                            service_field = position;
                            params.service = id;
                        }
                    } else {
                        map.next_value::<serde::de::IgnoredAny>()?;
                    }
                }
                // In lane order, whatever order the request spelled them in.
                params
                    .keys
                    .sort_by_key(|key| RESOURCE_FIELDS.iter().position(|f| *f == key.field));
                Ok(params)
            }
        }

        deserializer.deserialize_map(ByName)
    }
}

/// What a request is ordered with: the requests of the same lane.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum Lane {
    /// A session, forward stream, monitored host or tool run.
    Resource(ResourceKey),
    /// The files reached through one connection; `None` is the agent host's
    /// own file system.
    Files(Option<String>),
    /// The processes reached through one connection; `None` is the agent host.
    Processes(Option<String>),
    /// One agent-hosted tunnel.
    Tunnel(String),
    /// One agent-hosted service instance.
    Service(String),
    /// The saved connections and folders.
    Store,
    /// Everything else that names no resource: settings, updates, and every
    /// method this module does not know.
    General,
}

/// How a request uses its lane.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum Access {
    /// It only reads: it runs beside the other readers of the lane, after
    /// every earlier request that changes something.
    Shared,
    /// It changes something (or may): it runs after every earlier request of
    /// the lane, and nothing of the lane runs beside it.
    Exclusive,
}

/// Which requests a request must not run beside.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) enum Route {
    /// Alone: after everything read before it, before everything read after.
    Alone,
    /// In order with the other requests of one lane.
    Ordered(Lane, Access),
    /// Beside anything: it depends on no other request.
    Independent,
}

impl Route {
    /// The lane of the requests that name no resource and are not sorted
    /// into a lane of their own.
    fn general() -> Self {
        Route::Ordered(Lane::General, Access::Exclusive)
    }

    /// The route of a request that names no session, forward stream,
    /// monitored host or tool run (#7365).
    ///
    /// Only what must be ordered is: the requests that work on the same
    /// thing. A request that changes nothing on the agent runs beside
    /// anything. A method this table does not list, and a request whose lane
    /// id cannot be read, stay on the general lane, one at a time.
    fn session_less(method: &str, params: &PeekParams) -> Self {
        use Access::{Exclusive, Shared};

        // A connection's requests are served one at a time: a session daemon
        // serves its file and process requests in order and refuses more
        // than it can queue. The agent host's own readers run side by side.
        let by_connection =
            |lane: fn(Option<String>) -> Lane, access: Access| match &params.connection {
                LaneId::Absent => Route::Ordered(lane(None), access),
                LaneId::Id(id) => Route::Ordered(lane(Some(id.clone())), Exclusive),
                LaneId::Unreadable => Route::general(),
            };
        let by_id = |id: &LaneId, lane: fn(String) -> Lane, access: Access| match id {
            LaneId::Id(id) => Route::Ordered(lane(id.clone()), access),
            LaneId::Absent | LaneId::Unreadable => Route::general(),
        };

        match method {
            pm::CONNECTION_FILES_LIST
            | pm::CONNECTION_FILES_READ
            | pm::CONNECTION_FILES_READ_RANGE
            | pm::CONNECTION_FILES_STAT
            | pm::CONNECTION_FILES_REALPATH => by_connection(Lane::Files, Shared),
            pm::CONNECTION_FILES_WRITE
            | pm::CONNECTION_FILES_WRITE_RANGE
            | pm::CONNECTION_FILES_TRUNCATE
            | pm::CONNECTION_FILES_DELETE
            | pm::CONNECTION_FILES_RENAME
            | pm::CONNECTION_FILES_MKDIR
            | pm::CONNECTION_FILES_SET_PERMISSIONS
            | pm::CONNECTION_FILES_SET_OWNER
            | pm::CONNECTION_FILES_CREATE_SYMLINK
            | pm::CONNECTION_FILES_COPY => by_connection(Lane::Files, Exclusive),

            pm::CONNECTION_PROCESSES_LIST => by_connection(Lane::Processes, Shared),
            pm::CONNECTION_PROCESSES_KILL => by_connection(Lane::Processes, Exclusive),

            pm::TUNNEL_STATUS => by_id(&params.tunnel, Lane::Tunnel, Shared),
            pm::TUNNEL_START | pm::TUNNEL_STOP => by_id(&params.tunnel, Lane::Tunnel, Exclusive),

            pm::SERVICE_STATUS | pm::EMBEDDED_SERVER_ACTIVITY => {
                by_id(&params.service, Lane::Service, Shared)
            }
            pm::SERVICE_START
            | pm::SERVICE_STOP
            | pm::SERVICE_PAUSE
            | pm::SERVICE_RESUME
            | pm::EMBEDDED_SERVER_CLEAR_ACTIVITY => {
                by_id(&params.service, Lane::Service, Exclusive)
            }

            pm::CONNECTIONS_LIST => Route::Ordered(Lane::Store, Shared),
            pm::CONNECTIONS_CREATE
            | pm::CONNECTIONS_UPDATE
            | pm::CONNECTIONS_DELETE
            | pm::CONNECTIONS_FOLDERS_CREATE
            | pm::CONNECTIONS_FOLDERS_UPDATE
            | pm::CONNECTIONS_FOLDERS_DELETE => Route::Ordered(Lane::Store, Exclusive),

            // They read what no session-less request changes.
            pm::HEALTH_CHECK
            | pm::CONNECTION_LIST
            | pm::CONNECTION_LIST_HOST_SESSIONS
            | pm::CONNECTION_TYPES
            | pm::AGENT_LIST_CONNECTIONS
            | pm::AGENT_CRASH_REPORTS_LIST
            | pm::AGENT_CRASH_REPORTS_READ
            | pm::AGENT_LOGS_LIST
            | pm::AGENT_LOGS_READ
            | pm::TOOL_LIST
            | pm::SERVICE_LIST
            | pm::DOCKER_LIST_CONTAINERS
            | pm::SERIAL_LIST_PORTS
            | pm::HOST_ADDRESSES => Route::Independent,

            // Settings, updates, and whatever this agent does not know.
            _ => Route::general(),
        }
    }
}

/// Which notifications a request in flight holds.
#[derive(Debug, PartialEq)]
enum Concerns {
    /// Every notification.
    Everything,
    /// The notifications of these resources.
    Resources(Vec<ResourceKey>),
    /// A `connection.create`: every session not in the set, which holds the
    /// sessions known when the request started or named since.
    NewSessions(HashSet<String>),
}

impl Concerns {
    fn concerns(&self, key: &ResourceKey) -> bool {
        match self {
            Concerns::Everything => true,
            Concerns::Resources(keys) => keys.contains(key),
            Concerns::NewSessions(known) => key.session_id().is_some_and(|id| !known.contains(id)),
        }
    }
}

/// What one request line concerns: where it runs and what it holds.
#[derive(Debug, PartialEq)]
pub(super) struct RequestScope {
    route: Route,
    concerns: Concerns,
}

impl RequestScope {
    /// The scope of the request `line`: read by the method and params
    /// jsonrpsee dispatches on, in any spelling it accepts (#7665). A line
    /// jsonrpsee refuses, or whose params this module cannot read, runs
    /// alone.
    pub(super) fn of(line: &str) -> Self {
        let Ok(request) = serde_json::from_str::<Request<'_>>(line) else {
            return Self::alone();
        };
        let mut params = match request.params.as_deref() {
            None => PeekParams::default(),
            Some(raw) => match serde_json::from_str::<PeekParams>(raw.get()) {
                Ok(params) => params,
                Err(_) => return Self::alone(),
            },
        };
        let keys = std::mem::take(&mut params.keys);
        match request.method.as_ref() {
            INITIALIZE | AGENT_SHUTDOWN => Self::alone(),
            CONNECTION_CREATE => Self {
                route: Route::Independent,
                concerns: Concerns::NewSessions(HashSet::new()),
            },
            // A collect-and-return tool run keeps no state on the agent.
            TOOL_RUN => Self {
                route: Route::Independent,
                concerns: Concerns::Resources(keys),
            },
            method => Self {
                route: match keys.first() {
                    Some(key) => Route::Ordered(Lane::Resource(key.clone()), Access::Exclusive),
                    None => Route::session_less(method, &params),
                },
                concerns: Concerns::Resources(keys),
            },
        }
    }

    fn alone() -> Self {
        Self {
            route: Route::Alone,
            concerns: Concerns::Everything,
        }
    }

    /// Which requests this one must not run beside.
    pub(super) fn route(&self) -> &Route {
        &self.route
    }

    /// Whether the request creates a session, so the sessions that exist now
    /// must be recorded before it starts.
    pub(super) fn creates_a_session(&self) -> bool {
        matches!(self.concerns, Concerns::NewSessions(_))
    }

    /// Record the sessions that exist before a `connection.create` starts:
    /// their notifications keep flowing, a session that appears later is the
    /// new one and waits for the response. Until this is called a create
    /// holds every session.
    pub(super) fn set_existing_sessions(&mut self, ids: impl IntoIterator<Item = String>) {
        if let Concerns::NewSessions(known) = &mut self.concerns {
            known.extend(ids);
        }
    }
}

/// A notification waiting for a response.
struct Held {
    notification: JsonRpcNotification,
    /// The resources it names. Empty for an agent notice.
    keys: Vec<ResourceKey>,
    /// For an agent notice: the last request started before it was held. It
    /// waits for every request up to that one.
    after: u64,
}

/// The hold state of the requests in flight.
#[derive(Default)]
pub(super) struct InFlight {
    /// The requests in flight, by start order.
    running: BTreeMap<u64, Concerns>,
    /// The start order of the next request.
    next: u64,
    /// The held notifications, in the order the queues handed them out.
    held: Vec<Held>,
    /// How many held notifications name each resource.
    held_keys: HashMap<ResourceKey, usize>,
}

impl InFlight {
    /// A request starts: from now on it holds what it concerns. Returns the
    /// token to [`finish`](Self::finish) it with.
    pub(super) fn start(&mut self, scope: RequestScope) -> u64 {
        let mut concerns = scope.concerns;
        match &mut concerns {
            // The desktop knows a session it names: it is not a new one.
            Concerns::Resources(keys) => {
                for id in keys.iter().filter_map(ResourceKey::session_id) {
                    for other in self.running.values_mut() {
                        if let Concerns::NewSessions(known) = other {
                            known.insert(id.to_owned());
                        }
                    }
                }
            }
            Concerns::NewSessions(known) => {
                for other in self.running.values() {
                    if let Concerns::Resources(keys) = other {
                        known.extend(
                            keys.iter()
                                .filter_map(ResourceKey::session_id)
                                .map(str::to_owned),
                        );
                    }
                }
            }
            Concerns::Everything => {}
        }
        let token = self.next;
        self.next += 1;
        self.running.insert(token, concerns);
        token
    }

    /// Offer the next queued notification: `Some` when it may be written now,
    /// `None` when it was held for a response.
    pub(super) fn offer(
        &mut self,
        notification: JsonRpcNotification,
    ) -> Option<JsonRpcNotification> {
        if self.running.is_empty() && self.held.is_empty() {
            return Some(notification);
        }
        let keys = notification_keys(&notification);
        let waits = if keys.is_empty() {
            !self.running.is_empty()
        } else {
            keys.iter()
                .any(|key| self.held_keys.contains_key(key) || self.is_concerned(key))
        };
        if !waits {
            return Some(notification);
        }
        for key in &keys {
            *self.held_keys.entry(key.clone()).or_default() += 1;
        }
        self.held.push(Held {
            notification,
            keys,
            after: self.next.saturating_sub(1),
        });
        None
    }

    /// The request started as `token` has its `response`: return what no
    /// longer waits, in the order it was held, to write right after it.
    pub(super) fn finish(&mut self, token: u64, response: &str) -> Vec<JsonRpcNotification> {
        if let Some(Concerns::NewSessions(_)) = self.running.remove(&token) {
            if let Some(created) = created_session(response) {
                for other in self.running.values_mut() {
                    if let Concerns::NewSessions(known) = other {
                        known.insert(created.clone());
                    }
                }
            }
        }
        if self.held.is_empty() {
            return Vec::new();
        }

        let oldest_running = self.running.keys().next().copied();
        let mut released = Vec::new();
        // Resources with a notification that stays held in this pass: what
        // they emitted later stays behind it.
        let mut waiting: HashSet<ResourceKey> = HashSet::new();
        let mut notice_waiting = false;
        for held in std::mem::take(&mut self.held) {
            let waits = if held.keys.is_empty() {
                notice_waiting || oldest_running.is_some_and(|oldest| oldest <= held.after)
            } else {
                held.keys
                    .iter()
                    .any(|key| waiting.contains(key) || self.is_concerned(key))
            };
            if waits {
                notice_waiting |= held.keys.is_empty();
                waiting.extend(held.keys.iter().cloned());
                self.held.push(held);
                continue;
            }
            for key in &held.keys {
                if let Some(count) = self.held_keys.get_mut(key) {
                    *count -= 1;
                    if *count == 0 {
                        self.held_keys.remove(key);
                    }
                }
            }
            released.push(held.notification);
        }
        released
    }

    /// Whether a request in flight concerns `key`.
    fn is_concerned(&self, key: &ResourceKey) -> bool {
        self.running.values().any(|concerns| concerns.concerns(key))
    }
}

/// The resources a notification names.
fn notification_keys(notification: &JsonRpcNotification) -> Vec<ResourceKey> {
    RESOURCE_FIELDS
        .iter()
        .filter_map(|field| {
            let id = notification.params.get(*field)?.as_str()?;
            Some(ResourceKey {
                field,
                id: id.to_owned(),
            })
        })
        .collect()
}

/// The session a `connection.create` response names, if it succeeded.
fn created_session(response: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Response {
        result: Option<Created>,
    }
    #[derive(Deserialize)]
    struct Created {
        session_id: Option<String>,
    }
    serde_json::from_str::<Response>(response)
        .ok()?
        .result?
        .session_id
}

#[cfg(test)]
impl InFlight {
    /// How many notifications wait for a response.
    pub(super) fn held_len(&self) -> usize {
        self.held.len()
    }
}

#[cfg(test)]
#[path = "in_flight_tests.rs"]
mod tests;
