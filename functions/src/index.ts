// functions/src/index.ts

import {
  onDocumentUpdated,
  onDocumentCreated,
} from "firebase-functions/v2/firestore";
import * as logger from "firebase-functions/logger";
import * as admin from "firebase-admin";
import * as nodemailer from "nodemailer";

admin.initializeApp();

/**
 * GMAIL CREDENTIALS
 * Use the Gmail address you generated the app password for,
 * and the 16-character app password (NO spaces).
 */
const APP_EMAIL = "whataplay01@gmail.com";
const APP_EMAIL_PASSWORD = "odqs ibjo ykiu iikn"; // <-- put app password

// ---------- Nodemailer SMTP (Gmail) ----------
const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: APP_EMAIL,
    pass: APP_EMAIL_PASSWORD,
  },
});

// Optional: see in logs whether the transporter can connect
transporter.verify((err, success) => {
  if (err) {
    logger.error("Nodemailer transport verify failed", err);
  } else {
    logger.info("Nodemailer transport is ready:", success);
  }
});

function userNotifRef(uid: string) {
  return admin.firestore().collection("users").doc(uid).collection("notifications");
}

async function createUserNotification(uid: string, notif: any) {
  await userNotifRef(uid).add({
    ...notif,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    read: false,
  });
}

// ---------- Firestore trigger: users/{uid} updated ----------
export const onUserStatusChange = onDocumentUpdated(
  "users/{uid}",
  async (event: any) => {
    const before = event.data?.before?.data() as any | undefined;
    const after = event.data?.after?.data() as any | undefined;

    if (!before || !after) {
      logger.warn("Missing before/after data, skipping");
      return;
    }

    const uid = event.params.uid as string;

    const prevStatus = before.status as string | undefined;
    const newStatus = after.status as string | undefined;

    logger.info(`User ${uid} status change:`, prevStatus, "->", newStatus);

    // If status didn't change, no email + no notification
    if (prevStatus === newStatus) {
      logger.info("Status unchanged, not sending email/notification");
      return;
    }

    const email = (after.email as string | undefined)?.trim();
    const firstName = (after.firstName as string | undefined) ?? "there";
    const rejectionReason = after.rejectionReason as string | undefined;

    let subject = "";
    let text = "";
    let notif: any | null = null;

    if (newStatus === "approved") {
      subject = "Your VAWC Alert account has been approved";
      text = `Hi ${firstName},

Your application to have a VAWC Alert account has been approved.
You can now log in to the app and use all available features.

Thank you,
VAWC Admin`;

      notif = {
        type: "account_approved",
        title: "Account approved",
        body: "Your account application has been approved. You can now access all features.",
      };
    } else if (newStatus === "rejected") {
      subject = "Your VAWC Alert account application was rejected";
      text = `Hi ${firstName},

Unfortunately, your application to have a VAWC Alert account was rejected.

Reason:
${rejectionReason ?? "Not specified."}

You may update your details in the app and re-submit your application.

Thank you,
VAWC Admin`;

      notif = {
        type: "account_rejected",
        title: "Account rejected",
        body: `Your account application was rejected.\n\nReason: ${
          rejectionReason ?? "Not specified."
        }`,
      };
    } else {
      logger.info(`New status "${newStatus}" is not handled, skipping`);
      return;
    }

    // 1) Write notification to Firestore
    try {
      await createUserNotification(uid, notif);
      logger.info(`Notification created for user ${uid} (status "${newStatus}")`);
    } catch (err) {
      logger.error("Failed to create notification", err);
    }

    // 2) Send email (only if the user has an email)
    if (!email) {
      logger.info("No email on user doc, skipping email (notification already created)");
      return;
    }

    try {
      await transporter.sendMail({
        from: `"VAWC Admin" <${APP_EMAIL}>`,
        to: email,
        subject,
        text,
      });

      logger.info(`Status email sent to ${email} for status "${newStatus}"`);
    } catch (err) {
      logger.error("Failed to send status email", err);
    }
  }
);

// ---------- NEW: Firestore trigger: alerts/{alertId} created ----------
// Notifies the user that their alert was submitted.
export const onAlertCreated = onDocumentCreated(
  "alerts/{alertId}",
  async (event: any) => {
    const data = event.data?.data?.() as any | undefined;
    const alertId = event.params.alertId as string;

    if (!data) {
      logger.warn("Missing alert data on create, skipping");
      return;
    }

    // Your screenshot shows BOTH exist:
    // - data.userId
    // - data.reporter.uid
    const uid: string | undefined =
      (data.userId as string | undefined) ??
      (data.reporter?.uid as string | undefined);

    if (!uid) {
      logger.warn(`Alert ${alertId} has no userId/reporter.uid, cannot notify user`);
      return;
    }

    try {
      await createUserNotification(uid, {
        type: "alert_submitted",
        title: "Alert sent",
        body: "We have your alert. Please stay on the line/stand by while we wait for authorities to arrive and take action.",
        alertId,
      });

      logger.info(`Alert submitted notification created for uid=${uid}, alertId=${alertId}`);
    } catch (err) {
      logger.error("Failed to create alert submitted notification", err);
    }
  }
);

// ---------- NEW: Firestore trigger: alerts/{alertId} updated ----------
// Notifies the user when the admin marks the alert as resolved.
export const onAlertStatusChange = onDocumentUpdated(
  "alerts/{alertId}",
  async (event: any) => {
    const before = event.data?.before?.data() as any | undefined;
    const after = event.data?.after?.data() as any | undefined;
    const alertId = event.params.alertId as string;

    if (!before || !after) {
      logger.warn("Missing before/after alert data, skipping");
      return;
    }

    const prevStatus = (before.status ?? "").toString();
    const newStatus = (after.status ?? "").toString();

    if (prevStatus === newStatus) return;

    const uid: string | undefined =
      (after.userId as string | undefined) ??
      (after.reporter?.uid as string | undefined);

    if (!uid) {
      logger.warn(`Alert ${alertId} status changed but has no userId/reporter.uid`);
      return;
    }

    logger.info(`Alert ${alertId} status change: ${prevStatus} -> ${newStatus} (uid=${uid})`);

    // Only notify for resolved (add more statuses if you want)
    if (newStatus !== "resolved") return;

    const resolutionNote =
      (after.resolutionNote as string | undefined) ??
      (after.adminNote as string | undefined);

    const body = resolutionNote?.trim()
      ? `Your alert has been marked as resolved.\n\nNote: ${resolutionNote.trim()}`
      : "Your alert has been marked as resolved.";

    try {
      await createUserNotification(uid, {
        type: "alert_resolved",
        title: "Alert resolved",
        body,
        alertId,
      });

      logger.info(`Alert resolved notification created for uid=${uid}, alertId=${alertId}`);
    } catch (err) {
      logger.error("Failed to create alert resolved notification", err);
    }
  }
);
