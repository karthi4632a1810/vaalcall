import { useCallback, useEffect, useRef, useState } from "react";
import {
  Ban,
  Clock,
  LogOut,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Plus,
  Search,
  ShieldCheck,
  UserMinus,
  UserPlus,
  Users,
  Video,
  X,
} from "lucide-react";
import { apiRequest, ApiError, refreshAccessToken, setAccessToken } from "./lib/api";
import { SignalingClient, type WsEvent } from "./lib/ws";
import { playHangupTone, startRingtone, stopRingtone } from "./lib/audio";
import type {
  ActiveCallSession,
  AuthUser,
  CallRecord,
  CallType,
  Presence,
  RoomRecord,
  UserSummary,
} from "./types";
import { Avatar } from "./components/Avatar";
import { AuthScreen } from "./components/AuthScreen";
import { CallStage } from "./components/CallStage";
import { AdminPanel } from "./components/AdminPanel";

type Tab = "people" | "history" | "rooms" | "admin";

interface ToastItem {
  id: number;
  text: string;
  isError?: boolean;
}

function makeIdempotencyKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `call-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function outcomeBadge(state: string): { label: string; cls: string } {
  switch (state) {
    case "ENDED":
      return { label: "Completed", cls: "ok" };
    case "MISSED":
      return { label: "Missed", cls: "bad" };
    case "REJECTED":
      return { label: "Declined", cls: "warn" };
    case "CANCELLED":
      return { label: "Cancelled", cls: "" };
    case "FAILED":
      return { label: "Unavailable", cls: "bad" };
    default:
      return { label: state.toLowerCase(), cls: "" };
  }
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [tab, setTab] = useState<Tab>("people");
  const [myPresence, setMyPresence] = useState<Exclude<Presence, "offline">>("online");

  const [contacts, setContacts] = useState<UserSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<UserSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedUser, setSelectedUser] = useState<UserSummary | null>(null);

  const [history, setHistory] = useState<CallRecord[]>([]);
  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomMembers, setNewRoomMembers] = useState<string[]>([]);
  const [inviteUserId, setInviteUserId] = useState("");

  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [alreadyInCall, setAlreadyInCall] = useState<CallRecord | null>(null);
  const [endingExisting, setEndingExisting] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const wsRef = useRef<SignalingClient | null>(null);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const userRef = useRef<AuthUser | null>(null);
  const toastSeqRef = useRef(0);

  activeCallRef.current = activeCall;
  userRef.current = user;

  const notify = useCallback((text: string, isError = false) => {
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToasts((prev) => [...prev.slice(-3), { id, text, isError }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const loadContacts = useCallback(async () => {
    try {
      const res = await apiRequest<{ contacts: UserSummary[] }>("/contacts");
      setContacts(res.contacts);
    } catch {
      // Non-fatal during background refresh
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiRequest<{ calls: CallRecord[] }>("/calls/history");
      setHistory(res.calls);
    } catch {
      // Non-fatal during background refresh
    }
  }, []);

  const loadRooms = useCallback(async () => {
    try {
      const res = await apiRequest<{ rooms: RoomRecord[] }>("/rooms");
      setRooms(res.rooms);
    } catch {
      // Non-fatal during background refresh
    }
  }, []);

  const applyPresence = useCallback((userId: string, presence: Presence) => {
    setContacts((prev) => prev.map((c) => (c.id === userId ? { ...c, presence } : c)));
    setSearchResults((prev) => prev.map((u) => (u.id === userId ? { ...u, presence } : u)));
    setSelectedUser((prev) => (prev && prev.id === userId ? { ...prev, presence } : prev));
    setRooms((prev) =>
      prev.map((r) => ({
        ...r,
        members: r.members.map((m) =>
          m.userId === userId ? { ...m, user: { ...m.user, presence } } : m,
        ),
      })),
    );
  }, []);

  const loadActiveCall = useCallback(async (preferredCallId?: string): Promise<CallRecord | null> => {
    try {
      const res = await apiRequest<{ call: CallRecord | null }>("/calls/active");
      if (res.call) {
        setAlreadyInCall(res.call);
        return res.call;
      }
      if (preferredCallId) {
        const byId = await apiRequest<{ call: CallRecord }>(`/calls/${preferredCallId}`);
        if (["INITIATED", "RINGING", "ACCEPTED", "ACTIVE"].includes(byId.call.state)) {
          setAlreadyInCall(byId.call);
          return byId.call;
        }
      }
      setAlreadyInCall(null);
      return null;
    } catch {
      return null;
    }
  }, []);

  const clearActiveCall = useCallback(
    (message?: string, isError = false) => {
      stopRingtone();
      setActiveCall(null);
      setAlreadyInCall(null);
      if (message) notify(message, isError);
      void loadHistory();
    },
    [loadHistory, notify],
  );

  const handleWsEvent = useCallback(
    (ev: WsEvent) => {
      const me = userRef.current;
      const cur = activeCallRef.current;

      switch (ev.type) {
        case "authed": {
          if (!me || cur) return;
          const incoming = ev.pendingCalls.find((c) => c.callerId !== me.id);
          if (incoming) {
            setActiveCall({
              call: incoming,
              direction: "incoming",
              peerLabel: incoming.caller?.displayName ?? "Incoming caller",
              peerLoginId: incoming.caller?.loginId,
              isGroup: Boolean(incoming.roomId),
              phase: "ringing",
            });
            startRingtone("incoming");
          }
          break;
        }
        case "call:incoming": {
          if (cur && cur.call.id !== ev.callId) return;
          const callerName = ev.data.caller?.displayName ?? "Someone";
          setActiveCall({
            call: {
              id: ev.callId,
              type: ev.data.callType,
              state: "RINGING",
              callerId: "",
              livekitRoom: "",
              createdAt: new Date(ev.ts).toISOString(),
              ringingExpiresAt: new Date(ev.ts + 30_000).toISOString(),
              caller: ev.data.caller,
            },
            direction: "incoming",
            peerLabel: ev.data.group ? `${callerName} (group)` : callerName,
            peerLoginId: ev.data.caller?.loginId,
            isGroup: Boolean(ev.data.group),
            phase: "ringing",
          });
          startRingtone("incoming");
          break;
        }
        case "call:accepted": {
          if (!cur || cur.call.id !== ev.callId) return;
          stopRingtone();
          setActiveCall((prev) =>
            prev && prev.call.id === ev.callId && prev.phase === "ringing"
              ? { ...prev, phase: "connecting", call: { ...prev.call, state: "ACCEPTED" } }
              : prev,
          );
          break;
        }
        case "call:active": {
          if (!cur || cur.call.id !== ev.callId) return;
          setActiveCall((prev) =>
            prev && prev.call.id === ev.callId
              ? { ...prev, phase: "active", call: { ...prev.call, state: "ACTIVE" } }
              : prev,
          );
          break;
        }
        case "call:rejected": {
          setAlreadyInCall((prev) => (prev && prev.id === ev.callId ? null : prev));
          if (!cur || cur.call.id !== ev.callId) return;
          if (!cur.isGroup || cur.direction === "outgoing") {
            playHangupTone();
            clearActiveCall("Call declined.");
          }
          break;
        }
        case "call:cancelled": {
          setAlreadyInCall((prev) => (prev && prev.id === ev.callId ? null : prev));
          if (!cur || cur.call.id !== ev.callId) return;
          playHangupTone();
          clearActiveCall("Call cancelled.");
          break;
        }
        case "call:ended": {
          setAlreadyInCall((prev) => (prev && prev.id === ev.callId ? null : prev));
          if (!cur || cur.call.id !== ev.callId) return;
          playHangupTone();
          clearActiveCall("Call ended.");
          break;
        }
        case "call:timeout": {
          setAlreadyInCall((prev) => (prev && prev.id === ev.callId ? null : prev));
          if (!cur || cur.call.id !== ev.callId) return;
          playHangupTone();
          clearActiveCall("No answer.");
          break;
        }
        case "call:busy": {
          if (!cur || cur.call.id !== ev.callId) return;
          playHangupTone();
          clearActiveCall(ev.reason === "dnd" ? "User has Do not disturb on." : "User is busy.");
          break;
        }
        case "presence:changed": {
          applyPresence(ev.userId, ev.presence);
          break;
        }
        case "room:invited": {
          void loadRooms();
          notify("You were added to a group room.");
          break;
        }
        default:
          break;
      }
    },
    [applyPresence, clearActiveCall, loadRooms, notify],
  );

  // Restore session on reload using refresh cookie
  useEffect(() => {
    let mounted = true;
    (async () => {
      const token = await refreshAccessToken();
      if (token) {
        try {
          const me = await apiRequest<{ user: AuthUser }>("/auth/me");
          if (mounted) setUser(me.user);
        } catch {
          setAccessToken(null);
        }
      }
      if (mounted) setBooting(false);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  // Connect WS & load workspace data when authenticated
  useEffect(() => {
    if (!user) {
      wsRef.current?.disconnect();
      wsRef.current = null;
      return;
    }
    void loadContacts();
    void loadHistory();
    void loadRooms();
    void loadActiveCall();

    const client = new SignalingClient(
      handleWsEvent,
      setWsConnected,
      () => {
        setAccessToken(null);
        setUser(null);
        notify("Session expired. Please sign in again.", true);
      },
    );
    wsRef.current = client;
    client.connect();

    return () => {
      client.disconnect();
      wsRef.current = null;
      stopRingtone();
    };
  }, [user, handleWsEvent, loadContacts, loadHistory, loadRooms, notify]);

  // Debounced user directory search
  useEffect(() => {
    if (!user) return;
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ users: UserSummary[] }>(
          `/users/search?q=${encodeURIComponent(q)}`,
        );
        setSearchResults(res.users);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery, user]);

  async function startDirectCall(target: UserSummary, type: CallType) {
    try {
      const res = await apiRequest<{ call: CallRecord; busy?: boolean }>("/calls", {
        method: "POST",
        body: {
          type,
          calleeId: target.id,
          idempotencyKey: makeIdempotencyKey(),
        },
      });
      if (res.busy) {
        notify(
          res.call.endReason === "dnd"
            ? `${target.displayName} is set to Do not disturb.`
            : `${target.displayName} is on another call.`,
          true,
        );
        void loadHistory();
        return;
      }
      setActiveCall({
        call: res.call,
        direction: "outgoing",
        peerLabel: target.displayName,
        peerLoginId: target.loginId,
        isGroup: false,
        phase: "ringing",
      });
      startRingtone("outgoing");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const activeId = (err.data as { activeCallId?: string } | undefined)?.activeCallId;
        const existing = await loadActiveCall(activeId);
        if (existing) return;
      }
      notify(err instanceof Error ? err.message : "Could not place call.", true);
    }
  }

  async function startRoomCall(room: RoomRecord, type: CallType) {
    try {
      const res = await apiRequest<{ call: CallRecord }>("/calls", {
        method: "POST",
        body: {
          type,
          roomId: room.id,
          idempotencyKey: makeIdempotencyKey(),
        },
      });
      setActiveCall({
        call: res.call,
        direction: "outgoing",
        peerLabel: room.name,
        isGroup: true,
        phase: "connecting",
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const activeId = (err.data as { activeCallId?: string } | undefined)?.activeCallId;
        const existing = await loadActiveCall(activeId);
        if (existing) return;
      }
      notify(err instanceof Error ? err.message : "Could not start room call.", true);
    }
  }

  function getCallPeerLabel(call: CallRecord): { label: string; loginId?: string } {
    if (call.roomId) return { label: "Group call" };
    const other = call.participants
      ?.map((p) => p.user)
      .find((u): u is UserSummary => Boolean(u && u.id !== user?.id));
    if (other) return { label: other.displayName, loginId: other.loginId };
    if (call.caller && call.callerId !== user?.id) {
      return { label: call.caller.displayName, loginId: call.caller.loginId };
    }
    return { label: "Active call" };
  }

  function returnToExistingCall(call: CallRecord) {
    const peer = getCallPeerLabel(call);
    const isOutgoing = call.callerId === user?.id;
    const isRinging = call.state === "RINGING" || call.state === "INITIATED";
    setAlreadyInCall(null);
    setActiveCall({
      call,
      direction: isOutgoing ? "outgoing" : "incoming",
      peerLabel: peer.label,
      peerLoginId: peer.loginId,
      isGroup: Boolean(call.roomId),
      phase: isRinging ? "ringing" : "connecting",
    });
    if (isRinging) startRingtone(isOutgoing ? "outgoing" : "incoming");
  }

  async function endExistingCall(call: CallRecord) {
    setEndingExisting(true);
    try {
      const action = call.state === "RINGING" ? "cancel" : "end";
      try {
        await apiRequest(`/calls/${call.id}/${action}`, { method: "POST" });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && action === "end") {
          await apiRequest(`/calls/${call.id}/cancel`, { method: "POST" });
        } else {
          throw err;
        }
      }
      playHangupTone();
      setAlreadyInCall(null);
      notify("Call ended. You can start a new call now.");
      void loadHistory();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not end the active call.", true);
      await loadActiveCall();
    } finally {
      setEndingExisting(false);
    }
  }

  async function acceptCall() {
    if (!activeCall) return;
    stopRingtone();
    try {
      const res = await apiRequest<{ call: CallRecord }>(`/calls/${activeCall.call.id}/accept`, {
        method: "POST",
      });
      setActiveCall((prev) =>
        prev ? { ...prev, call: res.call, phase: "connecting" } : null,
      );
    } catch (err) {
      clearActiveCall(err instanceof Error ? err.message : "Call is no longer available.", true);
    }
  }

  async function declineCall() {
    if (!activeCall) return;
    const id = activeCall.call.id;
    clearActiveCall();
    await apiRequest(`/calls/${id}/reject`, { method: "POST" }).catch(() => undefined);
  }

  async function cancelCall() {
    if (!activeCall) return;
    const id = activeCall.call.id;
    clearActiveCall("Call cancelled.");
    await apiRequest(`/calls/${id}/cancel`, { method: "POST" }).catch(() => undefined);
  }

  async function endCall() {
    if (!activeCall) return;
    const id = activeCall.call.id;
    playHangupTone();
    clearActiveCall("Call ended.");
    await apiRequest(`/calls/${id}/end`, { method: "POST" }).catch(() => undefined);
  }

  async function toggleContact(target: UserSummary) {
    const exists = contacts.some((c) => c.id === target.id);
    try {
      if (exists) {
        await apiRequest(`/contacts/${target.id}`, { method: "DELETE" });
        notify(`Removed ${target.displayName} from contacts.`);
      } else {
        await apiRequest("/contacts", {
          method: "POST",
          body: { contactId: target.id },
        });
        notify(`Added ${target.displayName} to contacts.`);
      }
      await loadContacts();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not update contacts.", true);
    }
  }

  async function blockUser(target: UserSummary) {
    try {
      await apiRequest(`/users/${target.id}/block`, { method: "POST" });
      notify(`Blocked ${target.displayName}.`);
      setSelectedUser(null);
      await loadContacts();
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not block user.", true);
    }
  }

  async function createRoom() {
    if (!newRoomName.trim()) return;
    try {
      const res = await apiRequest<{ room: RoomRecord }>("/rooms", {
        method: "POST",
        body: { name: newRoomName.trim(), memberIds: newRoomMembers },
      });
      setNewRoomName("");
      setNewRoomMembers([]);
      setCreatingRoom(false);
      await loadRooms();
      setSelectedRoomId(res.room.id);
      notify(`Created room "${res.room.name}".`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not create room.", true);
    }
  }

  async function inviteToRoom(roomId: string) {
    if (!inviteUserId) return;
    try {
      await apiRequest(`/rooms/${roomId}/invite`, {
        method: "POST",
        body: { userId: inviteUserId },
      });
      setInviteUserId("");
      await loadRooms();
      notify("Invitation sent.");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not invite user.", true);
    }
  }

  async function leaveRoom(room: RoomRecord) {
    try {
      await apiRequest(`/rooms/${room.id}/leave`, { method: "POST" });
      setSelectedRoomId(null);
      await loadRooms();
      notify(`Left "${room.name}".`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not leave room.", true);
    }
  }

  async function handleLogout() {
    stopRingtone();
    await apiRequest("/auth/logout", { method: "POST" }).catch(() => undefined);
    wsRef.current?.disconnect();
    setAccessToken(null);
    setUser(null);
    setActiveCall(null);
    setSelectedUser(null);
    setSelectedRoomId(null);
    setContacts([]);
    setHistory([]);
    setRooms([]);
  }

  function updateMyPresence(next: Exclude<Presence, "offline">) {
    setMyPresence(next);
    wsRef.current?.sendPresence(next);
  }

  if (booting) {
    return (
      <div className="stage-welcome" style={{ height: "100%" }}>
        <p style={{ color: "var(--ink-muted)" }}>Loading VAAL CALL…</p>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={setUser} />;
  }

  const isAdmin = user.role === "ADMIN" || user.role === "SUPER_ADMIN";
  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) ?? null;
  const isContact = selectedUser ? contacts.some((c) => c.id === selectedUser.id) : false;
  const listPeople = searchQuery.trim().length >= 2 ? searchResults : contacts;
  const hasDetailOpen =
    (tab === "people" && selectedUser !== null) ||
    (tab === "rooms" && (selectedRoom !== null || creatingRoom));

  return (
    <div className={`app-shell${tab === "admin" ? " wide-main" : ""}`}>
      {/* Navigation rail */}
      <aside className="rail" aria-label="Primary navigation">
        <div className="rail-logo" title="VAAL CALL">
          <PhoneCall size={18} />
        </div>

        <nav className="rail-nav">
          <button
            type="button"
            className={`rail-btn${tab === "people" ? " active" : ""}`}
            onClick={() => setTab("people")}
            title="People & contacts"
            aria-label="People and contacts"
          >
            <Users size={19} />
          </button>
          <button
            type="button"
            className={`rail-btn${tab === "history" ? " active" : ""}`}
            onClick={() => {
              setTab("history");
              void loadHistory();
            }}
            title="Call history"
            aria-label="Call history"
          >
            <Clock size={19} />
          </button>
          <button
            type="button"
            className={`rail-btn${tab === "rooms" ? " active" : ""}`}
            onClick={() => {
              setTab("rooms");
              void loadRooms();
            }}
            title="Group rooms"
            aria-label="Group rooms"
          >
            <Video size={19} />
          </button>
          {isAdmin && (
            <button
              type="button"
              className={`rail-btn${tab === "admin" ? " active" : ""}`}
              onClick={() => setTab("admin")}
              title="Admin overview"
              aria-label="Admin overview"
            >
              <ShieldCheck size={19} />
            </button>
          )}
          <button
            type="button"
            className="rail-btn"
            onClick={() => void handleLogout()}
            title="Sign out"
            aria-label="Sign out"
            style={{ marginTop: "auto" }}
          >
            <LogOut size={18} />
          </button>
        </nav>

        <span
          className={`rail-conn${wsConnected ? " connected" : ""}`}
          title={wsConnected ? "Signaling connected" : "Reconnecting signaling…"}
          aria-label={wsConnected ? "Signaling connected" : "Reconnecting signaling"}
        />
      </aside>

      {/* Context side pane */}
      {tab !== "admin" && (
        <section className={`list-pane${hasDetailOpen ? " mobile-hidden" : ""}`}>
          <div className="pane-header">
            <div className="pane-title-row">
              <h1>
                {tab === "people" ? "People" : tab === "history" ? "History" : "Rooms"}
              </h1>
              {tab === "rooms" && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ height: 32, padding: "0 10px", fontSize: 12.5 }}
                  onClick={() => {
                    setSelectedRoomId(null);
                    setCreatingRoom(true);
                  }}
                >
                  <Plus size={15} />
                  New room
                </button>
              )}
            </div>

            {tab === "people" && (
              <div className="search-box">
                <Search size={15} />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search people by name or @vaal…"
                  aria-label="Search people"
                />
              </div>
            )}
          </div>

          <div className="pane-scroll">
            {tab === "people" && (
              <>
                <div className="section-label">
                  {searchQuery.trim().length >= 2
                    ? searching
                      ? "Searching…"
                      : `Results (${listPeople.length})`
                    : `Contacts (${contacts.length})`}
                </div>
                {listPeople.map((person) => (
                  <div
                    key={person.id}
                    className={`row-item${selectedUser?.id === person.id ? " selected" : ""}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedUser(person)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedUser(person);
                      }
                    }}
                  >
                    <Avatar name={person.displayName} size={36} presence={person.presence ?? "offline"} />
                    <div className="row-meta">
                      <div className="row-name">{person.displayName}</div>
                      <div className="row-sub">{person.loginId}</div>
                    </div>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="icon-btn accent"
                        title={`Voice call ${person.displayName}`}
                        aria-label={`Voice call ${person.displayName}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void startDirectCall(person, "VOICE");
                        }}
                      >
                        <Phone size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn accent"
                        title={`Video call ${person.displayName}`}
                        aria-label={`Video call ${person.displayName}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void startDirectCall(person, "VIDEO");
                        }}
                      >
                        <Video size={15} />
                      </button>
                    </div>
                  </div>
                ))}
                {!searching && listPeople.length === 0 && (
                  <div className="empty-list">
                    {searchQuery.trim().length >= 2
                      ? "No matching users found."
                      : "Search by name or handle above to find people and add them as contacts."}
                  </div>
                )}
              </>
            )}

            {tab === "history" && (
              <>
                {history.map((item) => {
                  const isOutgoing = item.callerId === user.id;
                  const others = (item.participants ?? [])
                    .map((p) => p.user)
                    .filter((u): u is UserSummary => Boolean(u && u.id !== user.id));
                  const peer = others[0];
                  const label = item.roomId
                    ? "Group call"
                    : peer?.displayName ?? "Unknown user";
                  const badge = outcomeBadge(item.state);
                  const DirIcon =
                    item.state === "MISSED"
                      ? PhoneMissed
                      : isOutgoing
                        ? PhoneOutgoing
                        : PhoneIncoming;

                  return (
                    <div key={item.id} className="row-item">
                      <Avatar name={label} size={36} />
                      <div className="row-meta">
                        <div className="row-name">{label}</div>
                        <div className="row-sub" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <DirIcon size={12} />
                          <span>{item.type === "VIDEO" ? "Video" : "Voice"}</span>
                          <span className={`pill ${badge.cls}`} style={{ padding: "1px 6px", fontSize: 11 }}>
                            {badge.label}
                          </span>
                          <span className="tabular">{formatTime(item.createdAt)}</span>
                        </div>
                      </div>
                      {!item.roomId && peer && (
                        <button
                          type="button"
                          className="icon-btn accent"
                          title={`Call ${peer.displayName} back`}
                          aria-label={`Call ${peer.displayName} back`}
                          onClick={() => void startDirectCall(peer, item.type)}
                        >
                          {item.type === "VIDEO" ? <Video size={15} /> : <Phone size={15} />}
                        </button>
                      )}
                    </div>
                  );
                })}
                {history.length === 0 && (
                  <div className="empty-list">No past calls yet.</div>
                )}
              </>
            )}

            {tab === "rooms" && (
              <>
                {rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    className={`row-item${selectedRoomId === room.id ? " selected" : ""}`}
                    onClick={() => {
                      setCreatingRoom(false);
                      setSelectedRoomId(room.id);
                    }}
                  >
                    <Avatar name={room.name} size={36} />
                    <div className="row-meta">
                      <div className="row-name">{room.name}</div>
                      <div className="row-sub">
                        {room.members.length} member{room.members.length === 1 ? "" : "s"}
                      </div>
                    </div>
                  </button>
                ))}
                {rooms.length === 0 && (
                  <div className="empty-list">
                    No group rooms yet. Select New room to start one.
                  </div>
                )}
              </>
            )}
          </div>

          <div className="me-bar">
            <Avatar name={user.displayName} size={32} presence={myPresence} />
            <div className="row-meta">
              <div className="row-name" style={{ fontSize: 13 }}>{user.displayName}</div>
              <div className="row-sub" style={{ fontSize: 11.5 }}>{user.loginId}</div>
            </div>
            <select
              aria-label="Your status"
              value={myPresence}
              onChange={(e) => updateMyPresence(e.target.value as Exclude<Presence, "offline">)}
            >
              <option value="online">Online</option>
              <option value="away">Away</option>
              <option value="busy">Busy</option>
              <option value="dnd">Do not disturb</option>
            </select>
          </div>
        </section>
      )}

      {/* Main workspace */}
      <main className={`main-pane${tab !== "admin" && !hasDetailOpen ? " mobile-hidden" : ""}`}>
        {!window.isSecureContext && (
          <div className="insecure-banner" role="alert">
            <span>
              Microphone, camera, and screen share are blocked on plain HTTP. Switch to
              HTTPS for calls on this network (accept the local certificate warning once).
            </span>
            <a
              href={`https://${window.location.hostname}:1499${window.location.pathname}${window.location.search}`}
            >
              Open HTTPS (:1499)
            </a>
          </div>
        )}
        {tab === "admin" && isAdmin && (
          <AdminPanel currentUserId={user.id} onNotify={notify} />
        )}

        {tab === "people" && selectedUser && (
          <div className="detail-card">
            <button
              type="button"
              className="btn btn-ghost"
              style={{ marginBottom: 14, paddingLeft: 6 }}
              onClick={() => setSelectedUser(null)}
            >
              Back to people
            </button>
            <div className="detail-hero">
              <Avatar
                name={selectedUser.displayName}
                size={64}
                presence={selectedUser.presence ?? "offline"}
              />
              <div>
                <h2>{selectedUser.displayName}</h2>
                <div className="row-sub">{selectedUser.loginId}</div>
                <div style={{ marginTop: 8 }}>
                  <span className={`pill${selectedUser.presence === "online" ? " ok" : ""}`}>
                    {selectedUser.presence ?? "offline"}
                  </span>
                </div>
              </div>
            </div>

            <div className="detail-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void startDirectCall(selectedUser, "VOICE")}
              >
                <Phone size={16} />
                Start voice call
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void startDirectCall(selectedUser, "VIDEO")}
              >
                <Video size={16} />
                Start video call
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void toggleContact(selectedUser)}
              >
                {isContact ? <UserMinus size={16} /> : <UserPlus size={16} />}
                {isContact ? "Remove contact" : "Add contact"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ color: "var(--danger)" }}
                onClick={() => void blockUser(selectedUser)}
              >
                <Ban size={16} />
                Block
              </button>
            </div>
          </div>
        )}

        {tab === "rooms" && creatingRoom && (
          <div className="inline-form-card">
            <h2 style={{ margin: 0, fontSize: 19 }}>Create group room</h2>
            <div className="field">
              <label htmlFor="room-name">Room name</label>
              <input
                id="room-name"
                className="input"
                type="text"
                value={newRoomName}
                onChange={(e) => setNewRoomName(e.target.value)}
                placeholder="Daily standup"
              />
            </div>

            <div className="field">
              <label>Invite contacts</label>
              <div className="check-list">
                {contacts.map((c) => {
                  const checked = newRoomMembers.includes(c.id);
                  return (
                    <label key={c.id} className="check-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setNewRoomMembers((prev) =>
                            checked ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                          )
                        }
                      />
                      <Avatar name={c.displayName} size={26} presence={c.presence ?? "offline"} />
                      <span>{c.displayName}</span>
                      <span className="row-sub">{c.loginId}</span>
                    </label>
                  );
                })}
                {contacts.length === 0 && (
                  <div className="empty-list" style={{ padding: 14 }}>
                    Add contacts from People first, or create the room now and invite later.
                  </div>
                )}
              </div>
            </div>

            <div className="detail-actions" style={{ marginTop: 4 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!newRoomName.trim()}
                onClick={() => void createRoom()}
              >
                Create room
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setCreatingRoom(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {tab === "rooms" && !creatingRoom && selectedRoom && (
          <div className="detail-card">
            <div className="detail-hero">
              <Avatar name={selectedRoom.name} size={56} />
              <div>
                <h2>{selectedRoom.name}</h2>
                <div className="row-sub">
                  {selectedRoom.members.length} participant
                  {selectedRoom.members.length === 1 ? "" : "s"}
                </div>
              </div>
            </div>

            <div className="detail-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={selectedRoom.members.length < 2}
                onClick={() => void startRoomCall(selectedRoom, "VOICE")}
              >
                <Phone size={16} />
                Start voice call
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={selectedRoom.members.length < 2}
                onClick={() => void startRoomCall(selectedRoom, "VIDEO")}
              >
                <Video size={16} />
                Start video call
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void leaveRoom(selectedRoom)}
              >
                Leave room
              </button>
            </div>

            {selectedRoom.members.length < 2 && (
              <p className="field-hint" style={{ marginTop: 10 }}>
                Invite at least one other member to start a group call.
              </p>
            )}

            <div style={{ marginTop: 22 }}>
              <div className="section-label" style={{ paddingLeft: 0 }}>Members</div>
              <div className="member-chips">
                {selectedRoom.members.map((m) => (
                  <span key={m.userId} className="member-chip">
                    <Avatar
                      name={m.user.displayName}
                      size={24}
                      presence={m.user.presence ?? "offline"}
                    />
                    <span>{m.user.displayName}</span>
                    <span className="row-sub">({m.role.toLowerCase()})</span>
                  </span>
                ))}
              </div>
            </div>

            {contacts.some((c) => !selectedRoom.members.some((m) => m.userId === c.id)) && (
              <div style={{ marginTop: 22, display: "flex", gap: 8, alignItems: "center" }}>
                <select
                  className="select"
                  aria-label="Choose contact to invite"
                  value={inviteUserId}
                  onChange={(e) => setInviteUserId(e.target.value)}
                >
                  <option value="">Select a contact to invite…</option>
                  {contacts
                    .filter((c) => !selectedRoom.members.some((m) => m.userId === c.id))
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.displayName} ({c.loginId})
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  className="btn"
                  disabled={!inviteUserId}
                  onClick={() => void inviteToRoom(selectedRoom.id)}
                >
                  Invite
                </button>
              </div>
            )}
          </div>
        )}

        {tab !== "admin" && !hasDetailOpen && (
          <div className="stage-welcome">
            <div className="welcome-inner">
              <h2>Signed in as {user.displayName}</h2>
              <p>
                Pick a contact or search for someone by name or handle to place a voice
                or video call, or open Rooms for group calls.
              </p>
              <div className="status-pills">
                <span className={`pill${wsConnected ? " ok" : " warn"}`}>
                  {wsConnected ? "Live signaling connected" : "Connecting signaling…"}
                </span>
                <span className="pill">{user.loginId}</span>
                {isAdmin && <span className="pill ok">Admin</span>}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Active call stage */}
      {activeCall && (
        <CallStage
          session={activeCall}
          onAccept={() => void acceptCall()}
          onDecline={() => void declineCall()}
          onCancel={() => void cancelCall()}
          onEnd={() => void endCall()}
          onConnected={() =>
            setActiveCall((prev) => (prev ? { ...prev, phase: "active" } : null))
          }
        />
      )}

      {/* Already in a call popup (bottom-right) */}
      {alreadyInCall && !activeCall && (() => {
        const peer = getCallPeerLabel(alreadyInCall);
        return (
          <aside className="active-call-popup" role="alertdialog" aria-label="Already in a call">
            <div className="active-call-popup-head">
              <div className="active-call-popup-title">
                <span className="popup-pulse" aria-hidden="true" />
                <strong>Already in a call</strong>
              </div>
              <button
                type="button"
                className="icon-btn"
                style={{ width: 26, height: 26 }}
                onClick={() => setAlreadyInCall(null)}
                aria-label="Dismiss popup"
              >
                <X size={15} />
              </button>
            </div>
            <div className="active-call-popup-body">
              <Avatar name={peer.label} size={38} presence="busy" />
              <div className="row-meta">
                <div className="row-name">{peer.label}</div>
                <div className="row-sub">
                  {alreadyInCall.type === "VIDEO" ? "Video call" : "Voice call"} ·{" "}
                  {alreadyInCall.state.toLowerCase()}
                </div>
              </div>
            </div>
            <div className="active-call-popup-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => returnToExistingCall(alreadyInCall)}
              >
                <Phone size={15} />
                Return to call
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={endingExisting}
                onClick={() => void endExistingCall(alreadyInCall)}
              >
                <PhoneOff size={15} />
                {endingExisting ? "Ending…" : "End call"}
              </button>
            </div>
          </aside>
        );
      })()}

      {/* Toasts */}
      <div className={`toast-stack${alreadyInCall && !activeCall ? " has-popup" : ""}`} aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.isError ? " error" : ""}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
