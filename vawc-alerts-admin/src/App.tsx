// src/App.tsx
import { useCallback, useEffect, useRef, useState } from "react";
import {
  collection,
  onSnapshot,
  query,
  orderBy,
  Timestamp,
  doc,
  updateDoc,
  type FirestoreError,
} from "firebase/firestore";

import { db, auth, googleProvider } from "./firebase";
import { onAuthStateChanged, signInWithPopup } from "firebase/auth";
import type { User } from "firebase/auth";
import "./App.css";

/* ---------- TYPES ---------- */

type AlertMedia = {
  url: string;
  type: string; // "image" | "video" | unknown
};

type FirestoreAlert = {
  alertId?: string;
  type?: string; // "immediate" | "report"
  description?: string | null;
  locationText?: string | null;
  lat?: number | null;
  lng?: number | null;
  media?: AlertMedia[];
  mediaCount?: number;
  userId?: string;
  email?: string;
  mobileE164?: string;
  reporter?: {
    uid?: string;
    email?: string;
    name?: string;
    mobileE164?: string;
  };
  createdAt?: Timestamp | null;
  status?: string; // "pending" | "resolved" | ...
};

type AlertDoc = FirestoreAlert & {
  id: string;
};

/* ---------- CONFIG ---------- */

const ADMIN_EMAILS = ["obliteratedimagination@gmail.com", "presillas18@gmail.com"];

/* ---------- HELPERS ---------- */

function formatDate(ts?: Timestamp | null): string {
  if (!ts) return "—";
  try {
    return ts.toDate().toLocaleString();
  } catch {
    return "—";
  }
}

function formatCoords(lat?: number | null, lng?: number | null): string {
  if (lat == null || lng == null) return "—";
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

function prettyType(type?: string): string {
  if (!type) return "—";
  if (type === "immediate") return "Immediate Help Needed";
  if (type === "report") return "Incident Report";
  return type;
}

/**
 * Build Google Maps URLs (NO API KEY needed)
 * - If lat/lng exist => use them (best accuracy)
 * - Else fallback to locationText query
 */
function buildMapsSearchUrl(alert: Pick<AlertDoc, "lat" | "lng" | "locationText">): string | null {
  const { lat, lng, locationText } = alert;

  if (lat != null && lng != null) {
    const q = `${lat},${lng}`;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
  }

  const text = (locationText ?? "").trim();
  if (text) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`;
  }

  return null;
}

function buildMapsDirectionsUrl(
  alert: Pick<AlertDoc, "lat" | "lng" | "locationText">
): string | null {
  const { lat, lng, locationText } = alert;

  if (lat != null && lng != null) {
    const dest = `${lat},${lng}`;
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
      dest
    )}&travelmode=driving`;
  }

  const text = (locationText ?? "").trim();
  if (text) {
    return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
      text
    )}&travelmode=driving`;
  }

  return null;
}

function getBestLocationLabel(alert: Pick<AlertDoc, "lat" | "lng" | "locationText">): string {
  if (alert.lat != null && alert.lng != null) return formatCoords(alert.lat, alert.lng);
  const t = (alert.locationText ?? "").trim();
  return t || "—";
}

async function copyToClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    alert("Link copied!.");
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    alert("Link copied! You can paste it in Messenger.");
  }
}

type NavigatorWithShare = Navigator & {
  share?: (data: ShareData) => Promise<void>;
};

async function shareLocation(message: string, url: string) {
  const nav = navigator as NavigatorWithShare;

  if (typeof nav.share === "function") {
    try {
      await nav.share({
        title: "VAWC Alert Location",
        text: message,
        url,
      });
      return;
    } catch {
      // fallback to copy
    }
  }

  await copyToClipboard(`${message}\n${url}`);
}

/* ---------- APP ---------- */

function App() {
  const [adminUser, setAdminUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [alerts, setAlerts] = useState<AlertDoc[]>([]);
  const [selectedAlert, setSelectedAlert] = useState<AlertDoc | null>(null);

  const [activeTab, setActiveTab] = useState<"pending" | "resolved">("pending");
  const [newAlertPopup, setNewAlertPopup] = useState<AlertDoc | null>(null);

  // ---- alert sound + screen red overlay ----
  const [isRinging, setIsRinging] = useState(false);
  const alertAudioRef = useRef<HTMLAudioElement | null>(null);

  const stopAlertSound = useCallback(() => {
    setIsRinging(false);
    const a = alertAudioRef.current;
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
  }, []);

  // ---- auth listener ----
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      const email = fbUser?.email ?? "";
      if (fbUser && ADMIN_EMAILS.includes(email)) {
        setAdminUser(fbUser);
      } else {
        setAdminUser(null);
        setAlerts([]);
      }
      setAuthLoading(false);
    });

    return () => unsub();
  }, []);

  // Play/stop sound when isRinging changes
  useEffect(() => {
    if (!isRinging) return;

    const a = alertAudioRef.current;
    if (!a) return;

    a.loop = true;
    a.currentTime = 0;

    a.play().catch((err) => {
      console.warn("Alert sound autoplay blocked until user interaction:", err);
    });

    return () => {
      a.pause();
      a.currentTime = 0;
    };
  }, [isRinging]);

  // Stop sound when admin clicks anywhere (capture mode)
  useEffect(() => {
    if (!isRinging) return;

    const onAnyClick = () => {
      stopAlertSound();
    };

    window.addEventListener("pointerdown", onAnyClick, true);

    return () => {
      window.removeEventListener("pointerdown", onAnyClick, true);
    };
  }, [isRinging, stopAlertSound]);

  // ---- alerts listener ----
  useEffect(() => {
    if (!adminUser) return;

    const qAlerts = query(collection(db, "alerts"), orderBy("createdAt", "desc"));

    let firstSnap = true;

    const unsub = onSnapshot(
      qAlerts,
      (snap) => {
        const list: AlertDoc[] = snap.docs.map((d) => {
          const data = d.data() as FirestoreAlert;
          return { id: d.id, ...data };
        });

        setAlerts((prev) => {
          if (!firstSnap) {
            const prevIds = new Set(prev.map((a) => a.id));
            const newlyAdded = list.find((a) => !prevIds.has(a.id));
            if (newlyAdded) {
              setNewAlertPopup(newlyAdded);
              setIsRinging(true);
            }
          }
          return list;
        });

        firstSnap = false;
      },
      (err: FirestoreError) => {
        console.error("onSnapshot(alerts) error", "code:", err.code, "message:", err.message);
        alert("Error loading alerts: " + err.message);
      }
    );

    return () => unsub();
  }, [adminUser]);

  // ---- handlers ----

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
      stopAlertSound();
      await auth.signOut();
      setSelectedAlert(null);
      setNewAlertPopup(null);
    } catch (e: unknown) {
      const err = e as Error;
      alert("Failed to sign out: " + err.message);
    }
  };

  const closeAlertModal = () => {
    stopAlertSound();
    setSelectedAlert(null);
  };

  const handleResolve = async () => {
    if (!selectedAlert) return;
    try {
      await updateDoc(doc(db, "alerts", selectedAlert.id), {
        status: "resolved",
      });

      setSelectedAlert((prev) => (prev ? { ...prev, status: "resolved" } : prev));
    } catch (e: unknown) {
      const err = e as Error;
      alert("Failed to mark as resolved: " + err.message);
    }
  };

  // ---- render states ----

  if (authLoading) {
    return (
      <div className="app-root">
        <audio ref={alertAudioRef} src="/alert-sound.mp3" preload="auto" />
        <header className="top-bar">
          <h1>VAWC Admin – Alerts</h1>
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
        <audio ref={alertAudioRef} src="/alert-sound.mp3" preload="auto" />
        <header className="top-bar">
          <h1>VAWC Admin – Alerts</h1>
        </header>
        <main className="content">
          <p>You must sign in with an admin Google account to view alerts.</p>
          <button className="btn-primary" onClick={handleSignIn}>
            Sign in with Google
          </button>
        </main>
      </div>
    );
  }

  const filteredAlerts = alerts.filter((a) => {
    const status = a.status ?? "pending";
    const isResolved = status === "resolved";
    return activeTab === "pending" ? !isResolved : isResolved;
  });

  return (
    <div className="app-root">
      <audio ref={alertAudioRef} src="/alert-sound.mp3" preload="auto" />

      {/* ✅ FULL-SCREEN RED FADING OVERLAY while ringing */}
      {isRinging && <div className="ringing-overlay" />}

      <header className="top-bar">
        <div className="top-bar-left">
          <img src="src/assets/admin-logo.png" alt="VAWCAlert Logo" className="web-logo" />
        <div>
          <h1>VAWC Admin – Alerts</h1>
          <p>View alerts sent from the mobile app.</p>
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
        <div className="tabs">
          <button
            className={activeTab === "pending" ? "tab tab-active" : "tab"}
            onClick={() => setActiveTab("pending")}
          >
            Pending
          </button>
          <button
            className={activeTab === "resolved" ? "tab tab-active" : "tab"}
            onClick={() => setActiveTab("resolved")}
          >
            Resolved
          </button>
        </div>

        {filteredAlerts.length === 0 ? (
          <p className="empty-state">No {activeTab === "pending" ? "pending" : "resolved"} alerts.</p>
        ) : (
          <table className="alerts-table">
            <thead>
              <tr>
                <th>Type</th>
                <th>Reporter</th>
                <th>Phone</th>
                <th>Created At</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filteredAlerts.map((a) => (
                <tr key={a.id} onClick={() => setSelectedAlert(a)}>
                  <td>{prettyType(a.type)}</td>
                  <td>{a.reporter?.name ?? a.email ?? "—"}</td>
                  <td>{a.mobileE164 ?? a.reporter?.mobileE164 ?? "—"}</td>
                  <td>{formatDate(a.createdAt)}</td>
                  <td>{a.status ?? "pending"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>

      {/* New alert popup – centered modal */}
      {newAlertPopup && (
        <div className="new-alert-backdrop">
          <div className="new-alert-modal">
            <h2>New Alert Received</h2>
            <p className="new-alert-main">
              {prettyType(newAlertPopup.type)} from{" "}
              {newAlertPopup.reporter?.name ?? newAlertPopup.email ?? "Unknown reporter"}
            </p>

            <div className="new-alert-meta">
              <p>
                <strong>Created At:</strong> {formatDate(newAlertPopup.createdAt)}
              </p>
              <p>
                <strong>Phone:</strong>{" "}
                {newAlertPopup.mobileE164 ?? newAlertPopup.reporter?.mobileE164 ?? "—"}
              </p>

              <p>
                <strong>Location:</strong>{" "}
                {(() => {
                  const dirUrl = buildMapsDirectionsUrl(newAlertPopup);
                  const searchUrl = buildMapsSearchUrl(newAlertPopup);
                  const bestUrl = dirUrl ?? searchUrl;

                  if (!bestUrl) return "—";

                  return (
                    <>
                      <a href={bestUrl} target="_blank" rel="noreferrer">
                        {getBestLocationLabel(newAlertPopup)}
                      </a>{" "}
                      <button
                        className="btn-secondary"
                        style={{ marginLeft: 8 }}
                        onClick={() =>
                          shareLocation(
                            `VAWC Alert location: ${getBestLocationLabel(newAlertPopup)}`,
                            bestUrl
                          )
                        }
                      >
                        Share
                      </button>
                    </>
                  );
                })()}
              </p>
            </div>

            <div className="new-alert-actions">
              <button
                className="btn-primary"
                onClick={() => {
                  stopAlertSound();
                  setSelectedAlert(newAlertPopup);
                  setNewAlertPopup(null);
                }}
              >
                View details
              </button>
              <button
                className="btn-secondary"
                onClick={() => {
                  stopAlertSound();
                  setNewAlertPopup(null);
                }}
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Alert details modal */}
      {selectedAlert && (
        <div className="modal-backdrop" onClick={closeAlertModal}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Alert Details</h2>

            <div className="modal-section">
              <h3>Summary</h3>
              <p>
                <strong>Type:</strong> {prettyType(selectedAlert.type)}
              </p>
              <p>
                <strong>Status:</strong> {selectedAlert.status ?? "pending"}
              </p>
              <p>
                <strong>Created At:</strong> {formatDate(selectedAlert.createdAt)}
              </p>
            </div>

            <div className="modal-section">
              <h3>Reporter</h3>
              <p>
                <strong>Name:</strong> {selectedAlert.reporter?.name ?? "—"}
              </p>
              <p>
                <strong>Email:</strong> {selectedAlert.reporter?.email ?? selectedAlert.email ?? "—"}
              </p>
              <p>
                <strong>Phone:</strong>{" "}
                {selectedAlert.mobileE164 ?? selectedAlert.reporter?.mobileE164 ?? "—"}
              </p>
              <p>
                <strong>User ID:</strong> {selectedAlert.userId ?? "—"}
              </p>
            </div>

            <div className="modal-section">
              <h3>Location</h3>

              {/* ✅ UPDATED: Remove "Open location..." link, show coords on top, rename label */}
              {(() => {
                const dirUrl = buildMapsDirectionsUrl(selectedAlert);
                const searchUrl = buildMapsSearchUrl(selectedAlert);
                const bestUrl = dirUrl ?? searchUrl;

                // Prefer true coordinates when available; otherwise fallback to locationText
                const coordsOrText =
                  selectedAlert.lat != null && selectedAlert.lng != null
                    ? formatCoords(selectedAlert.lat, selectedAlert.lng)
                    : getBestLocationLabel(selectedAlert);

                if (!bestUrl) {
                  return (
                    <p>
                      <strong>Location Coordinates:</strong> {coordsOrText}
                    </p>
                  );
                }

                return (
                  <>
                    {/* Coordinates on top */}
                    <p style={{ marginBottom: 10 }}>
                      <strong>Location Coordinates:</strong> {coordsOrText}
                    </p>

                    {/* Actions row */}
                    <p style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                      {dirUrl && (
                        <a href={dirUrl} target="_blank" rel="noreferrer">
                          Get directions
                        </a>
                      )}

                      <button className="btn-secondary" onClick={() => copyToClipboard(bestUrl)}>
                        Copy link
                      </button>

                      <button
                        className="btn-secondary"
                        onClick={() => shareLocation(`VAWC Alert location: ${coordsOrText}`, bestUrl)}
                      >
                        Share
                      </button>
                    </p>
                  </>
                );
              })()}
            </div>

            <div className="modal-section">
              <h3>Description</h3>
              <p>{selectedAlert.description || "—"}</p>
            </div>

            <div className="modal-section">
              <h3>Media</h3>
              {selectedAlert.media && selectedAlert.media.length > 0 ? (
                <ul className="media-list">
                  {selectedAlert.media.map((m, idx) => (
                    <li key={idx}>
                      <span className="pill">{m.type}</span>{" "}
                      <a href={m.url} target="_blank" rel="noreferrer">
                        Open
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No media attached.</p>
              )}
            </div>

            <div className="modal-actions">
              <button className="btn-secondary" onClick={closeAlertModal}>
                Close
              </button>
              <button
                className="btn-primary"
                onClick={handleResolve}
                disabled={selectedAlert.status === "resolved"}
              >
                {selectedAlert.status === "resolved" ? "Resolved" : "Mark as resolved"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
