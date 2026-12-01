import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";

const KLAVIYO = /klaviyo|klclick\d*\.com|kmail-lists|x-kmail-/i;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  const token = (req.headers.get("authorization") || "").replace("Bearer ", "");
  if (!token) return json({ error: "Please log in again." }, 401);
  const who = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: process.env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!who.ok) return json({ error: "Please log in again." }, 401);

  let client;
  try {
    const { email, appPassword, uid } = await req.json();
    if (!email || !appPassword) return json({ error: "Enter Yahoo ID and app passkey." }, 400);

    client = new ImapFlow({
      host: "imap.mail.yahoo.com", port: 993, secure: true, logger: false,
      auth: { user: email, pass: appPassword },
      socketTimeout: 8000, greetingTimeout: 8000, connectionTimeout: 8000,
    });
    client.on("error", () => {});
    await client.connect();
    await client.mailboxOpen("INBOX", { readOnly: true });

    if (!uid) {
      const emails = [];
      const total = client.mailbox.exists;
      if (total) {
        for await (const m of client.fetch(`${Math.max(1, total - 19)}:*`, { uid: true, envelope: true })) {
          emails.unshift({
            uid: m.uid,
            subject: m.envelope.subject || "(no subject)",
            from: m.envelope.from?.[0]?.address || "",
          });
        }
      }
      return json({ emails });
    }

    const info = await client.fetchOne(String(uid), { size: true }, { uid: true });
    if (!info) return json({ error: "Email not found." }, 404);
    if (info.size > 3000000) return json({ error: "This email is too large (over 3 MB)." }, 413);

    const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
    const mail = await simpleParser(msg.source);
    const head = msg.source.toString("utf8").split(/\r?\n\r?\n/)[0];
    const body = mail.html || mail.textAsHtml || "";

    if (KLAVIYO.test([head, body, mail.text, mail.from?.text, mail.subject].join("\n"))) {
      return json({ blocked: true });
    }

    return json({
      subject: mail.subject || "(no subject)",
      from: mail.from?.text || "",
      messageId: mail.messageId || "",
      head,
      body,
    });
  } catch (e) {
    const detail = [e?.responseText, e?.code, e?.message].filter(Boolean).join(" | ");
    return json({
      error: e?.authenticationFailed
        ? "Yahoo rejected the ID or app passkey (use your full Yahoo address and a fresh app password)."
        : "Could not read Yahoo Mail: " + detail,
    }, 400);
  } finally {
    if (client?.usable) await client.logout().catch(() => {});
  }
};
