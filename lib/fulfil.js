// Server-only: delivers what was paid for once Flitt confirms the payment.
// Food plan → the chosen program's PDF by email; Private → a welcome email.
// Every order is recorded in Supabase `orders` so Flitt's retried callbacks
// never send the same email twice.
import { SUPA_URL } from "./supabase";
import { PLANS, PROGRAMS } from "./data";
import { ORG } from "./legal";

const SERVICE = () => process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = "program-pdfs";

const sb = (path, init = {}) =>
  fetch(`${SUPA_URL}${path}`, {
    ...init,
    headers: { apikey: SERVICE(), Authorization: `Bearer ${SERVICE()}`, ...(init.headers || {}) },
    cache: "no-store",
  });

// Insert once; a retried callback finds the row and only resends if the
// first attempt never got as far as sending.
async function claimOrder(row) {
  await sb("/rest/v1/orders?on_conflict=order_id", {
    method: "POST",
    headers: { "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates" },
    body: JSON.stringify(row),
  });
  const r = await sb(`/rest/v1/orders?order_id=eq.${encodeURIComponent(row.order_id)}&select=emailed_at`);
  const [found] = r.ok ? await r.json() : [];
  if (!found) throw new Error("orders table unavailable");
  return !found.emailed_at;
}

const markEmailed = (orderId) =>
  sb(`/rest/v1/orders?order_id=eq.${encodeURIComponent(orderId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ emailed_at: new Date().toISOString() }),
  });

async function loadPdf(programId) {
  const r = await sb(`/storage/v1/object/${BUCKET}/${programId}.pdf`);
  if (!r.ok) throw new Error(`pdf ${programId}.pdf not found in ${BUCKET} (${r.status})`);
  return Buffer.from(await r.arrayBuffer()).toString("base64");
}

async function sendMail({ to, subject, html, attachments }) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM || `Bloomsize <${ORG.email}>`, to, subject, html, attachments }),
  });
  if (!r.ok) throw new Error(`resend ${r.status}: ${await r.text().catch(() => "")}`);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const shell = (title, body) => `<!doctype html><html lang="ka"><body style="margin:0;background:#EEF1EA;font-family:'FiraGO','Noto Sans Georgian',Arial,sans-serif;color:#1B3A27">
<div style="max-width:560px;margin:0 auto;padding:32px 20px">
<div style="background:#fff;border-radius:24px;padding:32px 28px">
<p style="margin:0 0 18px;font-size:22px;color:#224D30">Bloomsize</p>
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.35;font-weight:500">${title}</h1>
${body}
</div>
<p style="font-size:12px;line-height:1.6;color:#56624E;margin:18px 6px 0">${esc(ORG.legalName)} · ს/კ ${esc(ORG.idCode)}<br>${esc(ORG.address)} · ${esc(ORG.email)} · ${esc(ORG.phone)}</p>
</div></body></html>`;

const p = (t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#38442F">${t}</p>`;

export function fulfilmentReady() {
  return !!(SERVICE() && process.env.RESEND_API_KEY);
}

// Returns normally when the order is handled (or already was); throws when
// Flitt should retry later.
export async function fulfil({ orderId, paymentId, email, planId, programId, amount, currency, isTest }) {
  const plan = PLANS.find((x) => x.id === planId);
  const prog = planId === "food" ? PROGRAMS.find((x) => x.id === programId) : null;
  if (!plan || (planId === "food" && !prog)) throw new Error(`unknown plan ${planId}/${programId}`);
  // The signed amount must match the price we charge, or something is off.
  if (Number(amount) !== Math.round(plan.price * 100) || currency !== "GEL") {
    console.error("[fulfil] amount mismatch", orderId, amount, currency);
  }

  const fresh = await claimOrder({
    order_id: orderId, payment_id: paymentId || null, email, plan_id: planId,
    program_id: prog?.id || null, amount: Number(amount) || null, currency, is_test: !!isTest,
  });
  if (!fresh) return { skipped: true };

  if (prog) {
    const pdf = await loadPdf(prog.id);
    await sendMail({
      to: email,
      subject: `შენი პროგრამა „${prog.name}“ — Bloomsize`,
      html: shell(
        `გმადლობთ! შენი პროგრამა „${esc(prog.name)}“ მზადაა`,
        p("პროგრამა PDF ფაილად ამ წერილს ერთვის. გახსენი ტელეფონზე ან კომპიუტერზე და დაიწყე, როცა მზად იქნები.") +
          p(`შეკვეთის ნომერი: <b>${esc(orderId)}</b><br>თანხა: <b>${plan.price}₾</b>`) +
          p(`თუ ფაილი არ იხსნება ან კითხვა გაქვს, უბრალოდ უპასუხე ამ წერილს ან მოგვწერე: <a href="mailto:${ORG.email}" style="color:#224D30">${ORG.email}</a>`)
      ),
      attachments: [{ filename: `Bloomsize-${prog.id}.pdf`, content: pdf }],
    });
  } else {
    const wa = `https://wa.me/${ORG.phone.replace(/\D/g, "")}`;
    await sendMail({
      to: email,
      subject: "მოგესალმებით Bloomsize Private-ში",
      html: shell(
        "გმადლობთ! შენი Private პროგრამა დაწყებულია",
        p("შენი ნუტრიციოლოგი 24 საათში დაგიკავშირდება, რომ ერთად გავიაროთ შენი მიზანი, გემოვნება და დღის რეჟიმი.") +
          p(`თუ არ გინდა ლოდინი, მოგვწერე პირდაპირ: <a href="${wa}" style="color:#224D30">WhatsApp</a> ან <a href="mailto:${ORG.email}" style="color:#224D30">${ORG.email}</a>`) +
          p(`შეკვეთის ნომერი: <b>${esc(orderId)}</b><br>თანხა: <b>${plan.price}₾</b>`)
      ),
    });
  }

  // Copy to the business so every sale is visible without opening Flitt.
  await sendMail({
    to: process.env.ORDER_NOTIFY_EMAIL || ORG.email,
    subject: `${isTest ? "[TEST] " : ""}ახალი შეკვეთა: ${plan.name}${prog ? ` / ${prog.name}` : ""} — ${plan.price}₾`,
    html: shell("ახალი შეკვეთა", p(`მეილი: <b>${esc(email)}</b><br>პაკეტი: <b>${esc(plan.name)}${prog ? ` / ${esc(prog.name)}` : ""}</b><br>შეკვეთა: ${esc(orderId)}<br>გადახდა: ${esc(paymentId || "—")}`)),
  }).catch((e) => console.error("[fulfil] notify failed:", e.message));

  await markEmailed(orderId);
  return { sent: true };
}
