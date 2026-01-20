// src/App.tsx
import { useEffect, useMemo, useState } from "react";
import {
  collection,
  onSnapshot,
  query,
  where,
  doc,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore";
import { onAuthStateChanged, signInWithPopup } from "firebase/auth";
import type { User } from "firebase/auth";

import { db, auth, googleProvider } from "./firebase";
import "./App.css";

type FirestoreUser = {
  firstName?: string;
  lastName?: string;
  email?: string;
  mobileNumber?: string;
  address?: string;
  idType?: string;
  idImageFrontThumbUrl?: string;
  idImageBackThumbUrl?: string;
  idImageFrontUrl?: string;
  idImageBackUrl?: string;
  status?: string;
};

export type UserDoc = FirestoreUser & {
  id: string;
};

const ADMIN_EMAILS = [
  "obliteratedimagination@gmail.com",
  "presillas18@gmail.com",
];

function App() {
  const [pendingUsers, setPendingUsers] = useState<UserDoc[]>([]);
  const [selected, setSelected] = useState<UserDoc | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [actionLoading, setActionLoading] = useState(false);

  const [adminUser, setAdminUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // ✅ Alerts Admin URL (dev vs prod) — no ts-ignore needed
  const alertsAdminUrl = useMemo(() => {
    // In production (combined hosting), alerts admin is served inside /alerts/
    // In dev, it should be the alerts admin dev server URL/port (change if needed)
    const isDev = import.meta.env.DEV;
    return isDev ? "http://localhost:5174/" : "/alerts/";
  }, []);

  const openAlertsAdmin = () => {
    // open in new tab
    window.open(alertsAdminUrl, "_blank", "noreferrer");
  };

  // ---- auth listener ----
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      const email = fbUser?.email ?? "";
      if (fbUser && ADMIN_EMAILS.includes(email)) {
        setAdminUser(fbUser);
      } else {
        setAdminUser(null);
        setPendingUsers([]);
      }
      setAuthLoading(false);
    });

    return () => unsub();
  }, []);

  // ---- pending users listener (only when adminUser is set) ----
  useEffect(() => {
    if (!adminUser) return;

    const q = query(collection(db, "users"), where("status", "==", "pending"));

    const unsub = onSnapshot(
      q,
      (snap) => {
        console.log("pending snapshot size:", snap.size);
        const list: UserDoc[] = snap.docs.map((d) => {
          const data = d.data() as FirestoreUser;
          return { id: d.id, ...data };
        });
        setPendingUsers(list);
      },
      (err) => {
        console.error("onSnapshot error", "code:", err.code, "message:", err.message);
        alert("Error loading users: " + err.message);
      }
    );

    return () => unsub();
  }, [adminUser]);

  const closeModal = () => {
    if (actionLoading) return;
    setSelected(null);
    setRejectReason("");
  };

  const handleApprove = async (user: UserDoc) => {
    try {
      setActionLoading(true);

      // ⬇ This write triggers the Cloud Function that sends the approval email (if you set it up)
      await updateDoc(doc(db, "users", user.id), {
        status: "approved",
        hasProfile: true,
        statusUpdatedAt: serverTimestamp(),
        rejectionReason: null,
      });

      closeModal();
    } catch (e: unknown) {
      const err = e as { message?: string };
      alert("Failed to approve: " + (err.message ?? String(e)));
      setActionLoading(false);
    }
  };

  const handleReject = async (user: UserDoc) => {
    const reason = rejectReason.trim();
    if (!reason) {
      alert("Please enter a rejection reason.");
      return;
    }
    try {
      setActionLoading(true);
      await updateDoc(doc(db, "users", user.id), {
        status: "rejected",
        statusUpdatedAt: serverTimestamp(),
        rejectionReason: reason,
      });
      closeModal();
    } catch (e: unknown) {
      const err = e as Error;
      alert("Failed to reject: " + err.message);
      setActionLoading(false);
    }
  };

  const handleSignIn = async () => {
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (e: unknown) {
      const err = e as Error;
      alert("Failed to sign in: " + err.message);
    }
  };

  const handleSignOut = async () => {
    try {
      await auth.signOut();
      setSelected(null);
      setRejectReason("");
    } catch (e: unknown) {
      const err = e as Error;
      alert("Failed to sign out: " + err.message);
    }
  };

  // ---- render states ----
  if (authLoading) {
    return (
      <div className="app-root">
        <header className="top-bar">
          <h1>VAWC Admin – Account Applications</h1>
        </header>
        <main className="content">
          <p>Checking admin access…</p>
        </main>
      </div>
    );
  }

  if (!adminUser) {
    return (
      <div className="app-root">
        <header className="top-bar">
          <h1>VAWC Admin – Account Applications</h1>
        </header>
        <main className="content">
          <p>You must sign in with an admin Google account to manage applications.</p>
          <button className="btn-primary" onClick={handleSignIn}>
            Sign in with Google
          </button>
        </main>
      </div>
    );
  }

  return (
    <div className="app-root">
      <header className="top-bar">

      <div className="top-bar-left">
      <img
      src="src/assets/admin-logo.png"
      alt="VAWCAlert Logo"
      className="web-logo"
      ></img>

       <div>
          <h1>VAWC Admin – Account Applications</h1>
          <p>Review and approve or reject new user accounts.</p>

          {/* ✅ Quick link to Alerts Admin */}
          <button
            className="btn-secondary"
            onClick={openAlertsAdmin}
            style={{ marginTop: 10 }}
            title={`Open Alerts Admin: ${alertsAdminUrl}`}
          >
            Open Alerts Admin
          </button>
        </div>

      </div>

      

        <div className="admin-info">
          <span>{adminUser.email}</span>
          <button className="btn-secondary" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      </header>

      <main className="content">
        {pendingUsers.length === 0 ? (
          <p className="empty-state">No pending applications.</p>
        ) : (
          <table className="users-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Email</th>
                <th>Mobile</th>
                <th>Address</th>
                <th>ID Type</th>
              </tr>
            </thead>
            <tbody>
              {pendingUsers.map((u) => (
                <tr key={u.id} onClick={() => setSelected(u)}>
                  <td>{`${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || "—"}</td>
                  <td>{u.email || "—"}</td>
                  <td>{u.mobileNumber || "—"}</td>
                  <td className="truncate">{u.address || "—"}</td>
                  <td className="truncate">{u.idType || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>

      {selected && (
        <div className="modal-backdrop" onClick={closeModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Review Application</h2>

            <div className="modal-section">
              <h3>Basic Info</h3>
              <p>
                <strong>Name:</strong>{" "}
                {`${selected.firstName ?? ""} ${selected.lastName ?? ""}`.trim() ||
                  "—"}
              </p>
              <p>
                <strong>Email:</strong> {selected.email || "—"}
              </p>
              <p>
                <strong>Mobile:</strong> {selected.mobileNumber || "—"}
              </p>
              <p>
                <strong>Address:</strong> {selected.address || "—"}
              </p>
              <p>
                <strong>ID Type:</strong> {selected.idType || "—"}
              </p>
            </div>

            <div className="modal-section id-images">
              <h3>Valid ID</h3>
              <div className="id-image-row">
                <div>
                  <p>Front</p>
                  {selected.idImageFrontThumbUrl || selected.idImageFrontUrl ? (
                    <img
                      src={selected.idImageFrontUrl ?? selected.idImageFrontThumbUrl!}
                      alt="ID front"
                    />
                  ) : (
                    <span className="no-image">No image</span>
                  )}
                </div>
                <div>
                  <p>Back</p>
                  {selected.idImageBackThumbUrl || selected.idImageBackUrl ? (
                    <img
                      src={selected.idImageBackUrl ?? selected.idImageBackThumbUrl!}
                      alt="ID back"
                    />
                  ) : (
                    <span className="no-image">No image</span>
                  )}
                </div>
              </div>
            </div>

            <div className="modal-section">
              <h3>Reject reason (required when you click Reject)</h3>
              <textarea
                placeholder="Explain why this application is rejected…"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                rows={3}
              />
            </div>

            <div className="modal-actions">
              <button className="btn-secondary" onClick={closeModal} disabled={actionLoading}>
                Close
              </button>
              <button
                className="btn-danger"
                onClick={() => handleReject(selected)}
                disabled={actionLoading}
              >
                {actionLoading ? "Rejecting…" : "Reject"}
              </button>
              <button
                className="btn-primary"
                onClick={() => handleApprove(selected)}
                disabled={actionLoading}
              >
                {actionLoading ? "Approving…" : "Approve"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
