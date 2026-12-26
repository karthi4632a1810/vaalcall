import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { apiRequest } from "../lib/api";
import type { AdminStats, AuditEntry, AuthUser, SystemConfigInfo } from "../types";

interface AdminPanelProps {
  currentUserId: string;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function AdminPanel({ currentUserId, onNotify }: AdminPanelProps) {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [sysCfg, setSysCfg] = useState<SystemConfigInfo | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const [d, u, a, s] = await Promise.all([
        apiRequest<{ stats: AdminStats }>("/admin/dashboard"),
        apiRequest<{ users: AuthUser[] }>("/admin/users"),
        apiRequest<{ audit: AuditEntry[] }>("/admin/audit-logs"),
        apiRequest<{ config: SystemConfigInfo }>("/admin/system"),
      ]);
      setStats(d.stats);
      setUsers(u.users);
      setAudit(a.audit);
      setSysCfg(s.config);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed to load admin overview.", true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function toggleSuspend(target: AuthUser) {
    try {
      await apiRequest(`/admin/users/${target.id}/status`, {
        method: "PATCH",
        body: { suspended: !target.suspended },
      });
      onNotify(target.suspended ? `Reactivated ${target.loginId}` : `Suspended ${target.loginId}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Could not update user status.", true);
    }
  }

  return (
    <div className="admin-wrap">
      <div className="pane-title-row">
        <h1>Admin overview</h1>
        <button type="button" className="btn" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>

      <div className="stat-grid">
        <div className="stat-card">
          <div className="stat-label">Registered users</div>
          <div className="stat-value tabular">{stats?.users ?? "—"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Active calls</div>
          <div className="stat-value tabular">{stats?.activeCalls ?? "—"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Calls (24h)</div>
          <div className="stat-value tabular">{stats?.callsToday ?? "—"}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Missed / failed</div>
          <div className="stat-value tabular">{stats?.failedCalls ?? "—"}</div>
        </div>
      </div>

      {sysCfg && (
        <div className="panel-card">
          <h2>System configuration</h2>
          <div className="status-pills">
            <span className="pill">Ring timeout: {sysCfg.inviteTimeoutSec}s</span>
            <span className="pill">Max call: {Math.round(sysCfg.maxCallSec / 60)}m</span>
            <span className="pill">Max participants: {sysCfg.maxParticipants}</span>
            <span className={`pill${sysCfg.turnConfigured ? " ok" : " warn"}`}>
              TURN {sysCfg.turnConfigured ? "configured" : "missing"}
            </span>
            <span className={`pill${sysCfg.vapidConfigured ? " ok" : " warn"}`}>
              Web Push {sysCfg.vapidConfigured ? "configured" : "missing"}
            </span>
          </div>
        </div>
      )}

      <div className="panel-card">
        <h2>Users</h2>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Display name</th>
                <th>Handle</th>
                <th>Role</th>
                <th>Presence</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>{u.displayName}</td>
                  <td>{u.loginId}</td>
                  <td>{u.role.replace("_", " ").toLowerCase()}</td>
                  <td>
                    <span className={`pill${u.presence === "online" ? " ok" : ""}`}>
                      {u.presence ?? "offline"}
                    </span>
                  </td>
                  <td>{u.suspended ? "Suspended" : "Active"}</td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      style={{ height: 30, padding: "0 10px", fontSize: 12.5 }}
                      disabled={u.id === currentUserId}
                      onClick={() => void toggleSuspend(u)}
                    >
                      {u.suspended ? "Reactivate" : "Suspend"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel-card">
        <h2>Recent audit events</h2>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {audit.slice(0, 30).map((entry) => (
                <tr key={entry.id}>
                  <td className="tabular">{new Date(entry.createdAt).toLocaleString()}</td>
                  <td>{entry.action}</td>
                  <td>{entry.detail ? JSON.stringify(entry.detail) : "—"}</td>
                </tr>
              ))}
              {audit.length === 0 && (
                <tr>
                  <td colSpan={3} style={{ color: "var(--ink-muted)" }}>
                    No audit entries yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
