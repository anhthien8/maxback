// MaxBack email sequence: signup capture, 5-step welcome drip, unsubscribe.
//   POST /api/subscribe      {email, lang, hp}   -> stores subscriber, sends email 1 at once
//   GET|POST /api/unsub?e=&t=                    -> one-click unsubscribe (signed link)
//   GET  /api/subscribers                        -> admin: counts + latest subscribers
//   GET  /api/mail-preview?lang=&step=           -> admin: rendered email HTML
//   POST /api/mail-test?to=&lang=&step=          -> admin: send one email of the sequence
//   cron (hourly)                                -> sends every step that is due
import COPY from "./mailcopy.js";

const SITE = "https://vip.cspaceship.agency";
const DAYS = [0, 1, 3, 5, 8]; // send day of each step, counted from signup
const LANGS = Object.keys(COPY);
const NF = { vi: "vi-VN", en: "en-US", ko: "ko-KR", jp: "ja-JP", sc: "zh-CN", tc: "zh-TW", es: "es-ES", pt: "pt-BR", fr: "fr-FR", ru: "ru-RU", ar: "ar", id: "id-ID", tr: "tr-TR", mn: "mn-MN", uz: "uz-UZ" };
const HTML_LANG = { jp: "ja", sc: "zh-Hans", tc: "zh-Hant" };
const EMAIL_RE = /^[^\s@<>()",;:]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}$/;

const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const fill = (s, v) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in v ? v[k] : m));
const addDays = (d, n) => new Date(new Date(d.replace(" ", "T") + "Z").getTime() + n * 864e5).toISOString().slice(0, 19).replace("T", " ");
const nowSql = () => new Date().toISOString().slice(0, 19).replace("T", " ");

async function hmac(secret, msg) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(s)].slice(0, 16).map(x => x.toString(16).padStart(2, "0")).join("");
}
async function sha256(v) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
async function isAdmin(req, env) {
  const p = req.headers.get("x-admin-pass") || "";
  if (!p) return false;
  if (env.MAIL_ADMIN_KEY && p === env.MAIL_ADMIN_KEY) return true;
  return !!env.ADMIN_HASH && (await sha256(p)) === env.ADMIN_HASH;
}
const unsubUrl = async (env, email) => `${SITE}/api/unsub?e=${encodeURIComponent(email)}&t=${await hmac(env.UNSUB_SECRET || "x", email.toLowerCase())}`;

// ---------- partner data (live from D1) ----------
async function partners(env) {
  const { results } = await env.DB.prepare("SELECT slug,name,rate,cpa,pop,type FROM exchange_links WHERE status='active'").all();
  const by = (a, b) => b.rate - a.rate || b.pop - a.pop;
  const crypto_ = results.filter(x => x.type === "Crypto").sort(by);
  const forex = results.filter(x => x.type === "Forex").sort((a, b) => (b.cpa || 0) - (a.cpa || 0) || by(a, b));
  const popular = results.filter(x => x.type === "Crypto").sort((a, b) => b.pop - a.pop || b.rate - a.rate);
  return { n: results.length, crypto: crypto_, forex, popular };
}

// ---------- rendering ----------
const C = {
  bg: "#eef0f6", card: "#ffffff", ink: "#161a26", muted: "#5b6478", line: "#e4e7f0",
  head: "#121620", accent: "#5b4ee6", accentInk: "#ffffff", soft: "#f4f3ff", warn: "#fff7ed", warnLine: "#f59e0b",
};
const FONT = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans',sans-serif";

function button(href, label, rtl) {
  const arrow = rtl ? "&larr;" : "&rarr;";
  const text = rtl ? `${arrow}&nbsp; ${esc(label)}` : `${esc(label)} &nbsp;${arrow}`;
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:26px 0 6px"><tr><td align="center" bgcolor="${C.accent}" style="border-radius:999px">
<a href="${esc(href)}" target="_blank" style="display:inline-block;padding:14px 30px;font:700 16px/1.2 ${FONT};color:${C.accentInk};text-decoration:none;border-radius:999px;background:${C.accent}"><span style="color:${C.accentInk}">${text}</span></a></td></tr></table>`;
}

function exRows(list, t, rtl, utm) {
  const al = rtl ? "left" : "right";
  return list.map(x => {
    const label = x.cpa ? fill(t["c.cpa"], { cpa: x.cpa }) : fill(t["c.rate"], { rate: x.rate });
    return `<tr><td style="padding:12px 0;border-top:1px solid ${C.line}" width="44" valign="middle"><img src="${SITE}/logos/${esc(x.slug)}.png" width="36" height="36" alt="" style="display:block;border-radius:8px;border:0"></td>
<td style="padding:12px 10px;border-top:1px solid ${C.line};font:600 15px/1.35 ${FONT};color:${C.ink}" valign="middle">${esc(x.name)}<br><span style="font:500 13.5px ${FONT};color:#1f8a4c">${esc(label)}</span></td>
<td style="padding:12px 0;border-top:1px solid ${C.line}" align="${al}" valign="middle"><a href="${SITE}/reg/${esc(x.slug)}?${utm}" target="_blank" style="display:inline-block;padding:9px 16px;border-radius:999px;background:${C.soft};color:${C.accent};font:700 13.5px ${FONT};text-decoration:none;white-space:nowrap">${esc(t["c.open"])}</a></td></tr>`;
  }).join("");
}
const exTable = (title, rows) => `<p style="margin:26px 0 4px;font:700 13px ${FONT};letter-spacing:.06em;text-transform:uppercase;color:${C.muted}">${esc(title)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${rows}</table>`;
const P = s => `<p style="margin:0 0 14px;font:400 16px/1.6 ${FONT};color:${C.ink}">${s}</p>`;

export async function render(env, lang, step, email) {
  const t = COPY[lang] || COPY.en;
  const rtl = lang === "ar";
  const k = `e${step + 1}.`;
  const d = await partners(env);
  const utm = `utm_source=email&utm_medium=drip&utm_campaign=mb${step + 1}`;
  const nf = n => new Intl.NumberFormat(NF[lang] || "en-US").format(n);
  let body = "", text = [];
  const ptxt = s => { body += P(esc(s)); text.push(s); };

  if (step === 0) {
    ptxt(t["e1.p1"]);
    body += `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 4px">` + [t["e1.s1"], t["e1.s2"], t["e1.s3"]].map((s, i) =>
      `<tr><td width="38" valign="top" style="padding:6px 0"><div style="width:28px;height:28px;border-radius:999px;background:${C.accent};color:#fff;font:700 14px/28px ${FONT};text-align:center">${i + 1}</div></td><td style="padding:6px 0 10px;font:400 15.5px/1.55 ${FONT};color:${C.ink}">${esc(s)}</td></tr>`).join("") + `</table>`;
    text.push(...[t["e1.s1"], t["e1.s2"], t["e1.s3"]].map((s, i) => `${i + 1}. ${s}`));
    body += exTable(t["c.top"], exRows(d.crypto.slice(0, 3), t, rtl, utm));
    body += button(`${SITE}/?${utm}#exchanges`, fill(t["e1.btn"], { n: d.n }), rtl);
  } else if (step === 1) {
    const v = { vol: nf(100000), fee: nf(45), back: nf(36), year: nf(432) };
    ptxt(fill(t["e2.p1"], v));
    body += `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:6px 0 18px;background:${C.soft};border-radius:14px"><tr>
<td style="padding:16px 18px;font:400 13px ${FONT};color:${C.muted}" width="50%">0.045% &times; ${v.vol}<br><b style="font:700 22px ${FONT};color:${C.ink}">${v.fee} USDT</b></td>
<td style="padding:16px 18px;font:400 13px ${FONT};color:${C.muted}" width="50%">80% / 12 &times;<br><b style="font:700 22px ${FONT};color:#1f8a4c">+${v.year} USDT</b></td></tr></table>`;
    ptxt(fill(t["e2.p2"], v));
    ptxt(t["e2.p3"]);
    body += button(`${SITE}/?${utm}#calc`, t["e2.btn"], rtl);
  } else if (step === 2) {
    for (const i of [1, 2, 3]) {
      body += `<p style="margin:18px 0 6px;font:700 16.5px/1.4 ${FONT};color:${C.ink}">${esc(t[`e3.q${i}`])}</p>` + P(esc(t[`e3.a${i}`]));
      text.push(t[`e3.q${i}`], t[`e3.a${i}`]);
    }
    const top = d.popular[0];
    body += button(`${SITE}/reg/${top.slug}?${utm}`, fill(t["e3.btn"], { name: top.name }), rtl);
  } else if (step === 3) {
    ptxt(t["e4.p1"]);
    body += exTable(t["c.crypto"], exRows(d.crypto.slice(0, 3), t, rtl, utm));
    body += exTable(t["c.forex"], exRows(d.forex.slice(0, 2), t, rtl, utm));
    body += `<div style="height:16px"></div>`;
    ptxt(t["e4.p2"]);
    body += button(`${SITE}/?${utm}#exchanges`, t["e4.btn"], rtl);
  } else {
    ptxt(t["e5.p1"]);
    ptxt(t["e5.p2"]);
    body += exTable(t["c.top"], exRows(d.crypto.slice(0, 3), t, rtl, utm));
    const top = d.crypto[0];
    body += button(`${SITE}/reg/${top.slug}?${utm}`, fill(t["e5.btn"], { name: top.name }), rtl);
    body += `<div style="height:10px"></div>`;
    ptxt(t["e5.p3"]);
    ptxt(t["e5.p4"]);
  }

  const un = await unsubUrl(env, email);
  const side = rtl ? "right" : "left";
  const html = `<!DOCTYPE html><html lang="${HTML_LANG[lang] || lang}" dir="${rtl ? "rtl" : "ltr"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(t[k + "subject"])}</title></head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.bg}">${esc(t[k + "pre"])}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="${C.bg}" style="background:${C.bg}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:580px" dir="${rtl ? "rtl" : "ltr"}">
<tr><td bgcolor="${C.head}" style="background:${C.head};border-radius:18px 18px 0 0;padding:22px 30px;text-align:${side}"><a href="${SITE}/?${utm}" style="font:800 22px ${FONT};color:#ffffff;text-decoration:none;letter-spacing:-.01em" dir="ltr">Max<span style="color:#b9b5f5">Back</span></a></td></tr>
<tr><td bgcolor="${C.card}" style="background:${C.card};padding:32px 30px 26px;text-align:${side};border-radius:0 0 18px 18px">
<h1 style="margin:0 0 18px;font:800 25px/1.3 ${FONT};color:${C.ink}">${esc(t[k + "h"])}</h1>
${body}
<p style="margin:26px 0 4px;font:400 15px/1.6 ${FONT};color:${C.ink}">${esc(t["c.reply"])}</p>
<p style="margin:0 0 22px;font:600 15px/1.6 ${FONT};color:${C.ink}">${esc(t["c.sign"])}</p>
<p style="margin:0;padding:12px 14px;background:${C.warn};border-${side}:3px solid ${C.warnLine};border-radius:6px;font:400 12.5px/1.55 ${FONT};color:#7c4a03">${esc(t["c.risk"])}</p>
</td></tr>
<tr><td style="padding:18px 30px;text-align:center;font:400 12px/1.6 ${FONT};color:${C.muted}">${esc(t["c.why"])}<br><a href="${esc(un)}" style="color:${C.muted};text-decoration:underline">${esc(t["c.unsub"])}</a> &middot; MaxBack &middot; a cspaceship.agency project</td></tr>
</table></td></tr></table></body></html>`;

  const plain = [t[k + "h"], "", ...text, "", t["c.reply"], t["c.sign"], "", t["c.risk"], "", `${t["c.unsub"]}: ${un}`].join("\n");
  return { subject: t[k + "subject"], html, text: plain, unsub: un };
}

async function sendStep(env, sub, step, to = sub.email) {
  const m = await render(env, sub.lang, step, sub.email);
  const msg = {
    to, from: { email: env.MAIL_FROM || "hello@cspaceship.agency", name: "MaxBack" },
    replyTo: env.REPLY_TO || "contact@cspaceship.agency",
    subject: m.subject, html: m.html, text: m.text,
    headers: { "List-Unsubscribe": `<${m.unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  };
  try {
    return { ok: true, id: (await env.EMAIL.send(msg)).messageId };
  } catch (e) {
    // retry once without custom headers in case the service rejects them
    if (String(e.code || e.message).toLowerCase().includes("header")) {
      delete msg.headers;
      try { return { ok: true, id: (await env.EMAIL.send(msg)).messageId }; } catch (e2) { e = e2; }
    }
    return { ok: false, error: `${e.code || ""} ${e.message || e}`.trim().slice(0, 300) };
  }
}

// send the subscriber's current step and move them forward
async function deliver(env, sub) {
  const r = await sendStep(env, sub, sub.step);
  await env.DB.prepare("INSERT INTO email_log (sub_id,step,ok,message_id,error) VALUES (?,?,?,?,?)").bind(sub.id, sub.step, r.ok ? 1 : 0, r.id || null, r.error || null).run();
  if (r.ok) {
    const next = sub.step + 1;
    const done = next >= DAYS.length;
    await env.DB.prepare("UPDATE subscribers SET step=?,status=?,next_at=?,sent=sent+1,last_sent_at=datetime('now'),last_error=NULL,updated_at=datetime('now') WHERE id=?")
      .bind(next, done ? "done" : "active", done ? null : addDays(sub.created_at, DAYS[next]), sub.id).run();
  } else {
    const bad = /invalid|not.?exist|no.?such|suppress|blocked/i.test(r.error) && !/recipient.*(verified|allowed)|plan|limit/i.test(r.error);
    await env.DB.prepare("UPDATE subscribers SET last_error=?,status=?,next_at=datetime('now','+6 hours'),updated_at=datetime('now') WHERE id=?")
      .bind(r.error, bad ? "bounced" : "active", sub.id).run();
  }
  return r;
}

export async function runDue(env) {
  const { results } = await env.DB.prepare("SELECT * FROM subscribers WHERE status='active' AND next_at<=datetime('now') ORDER BY next_at LIMIT 40").all();
  let ok = 0, fail = 0;
  for (const s of results) (await deliver(env, s)).ok ? ok++ : fail++;
  return { due: results.length, ok, fail };
}

async function subscribe(req, env, ctx) {
  const b = await req.json().catch(() => ({}));
  const lang = LANGS.includes(b.lang) ? b.lang : "vi";
  const t = COPY[lang];
  if (b.hp) return json({ ok: true, msg: fill(t.ok, { email: "" }) }); // honeypot: pretend success
  const email = String(b.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) return json({ ok: false, msg: t.bad }, 400);
  const ip = await sha256((req.headers.get("cf-connecting-ip") || "") + (env.UNSUB_SECRET || ""));
  const recent = await env.DB.prepare("SELECT count(*) AS n FROM subscribers WHERE ip_hash=? AND created_at>datetime('now','-1 hour')").bind(ip).first();
  if (recent.n >= 5) return json({ ok: false, msg: t.err }, 429);
  const src = String(b.src || "home").slice(0, 40);
  const ex = await env.DB.prepare("SELECT * FROM subscribers WHERE email=?").bind(email).first();
  let sub = ex;
  if (!ex) {
    sub = await env.DB.prepare("INSERT INTO subscribers (email,lang,src,country,ip_hash,next_at) VALUES (?,?,?,?,?,datetime('now')) RETURNING *")
      .bind(email, lang, src, req.cf?.country || null, ip).first();
  } else if (ex.status === "unsub" || ex.status === "bounced") {
    sub = await env.DB.prepare("UPDATE subscribers SET status='active',step=0,lang=?,created_at=datetime('now'),next_at=datetime('now'),updated_at=datetime('now') WHERE id=? RETURNING *").bind(lang, ex.id).first();
  } else {
    return json({ ok: true, msg: fill(t.ok, { email }) }); // already in the sequence: do not resend
  }
  ctx.waitUntil(deliver(env, sub).catch(() => {}));
  return json({ ok: true, msg: fill(t.ok, { email }) });
}

function page(title, msg, btn) {
  return new Response(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121620;color:#e8ecf4;font:16px/1.55 system-ui,sans-serif}.c{text-align:center;padding:40px;max-width:460px}a{display:inline-block;margin-top:22px;padding:13px 26px;border-radius:99px;background:#b9b5f5;color:#1a1533;font-weight:600;text-decoration:none}</style></head>
<body><div class="c"><h1 style="font-size:24px">Max<span style="color:#b9b5f5">Back</span></h1><p>${esc(msg)}</p><a href="/">${esc(btn)}</a></div></body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

async function unsub(req, env, url) {
  const email = (url.searchParams.get("e") || "").toLowerCase();
  const tok = url.searchParams.get("t") || "";
  if (!email || tok !== (await hmac(env.UNSUB_SECRET || "x", email))) return page("MaxBack", "Invalid link.", "MaxBack");
  const row = await env.DB.prepare("UPDATE subscribers SET status='unsub',next_at=NULL,updated_at=datetime('now') WHERE email=? RETURNING lang").bind(email).first();
  if (req.method === "POST") return new Response("ok");
  const t = COPY[row?.lang] || COPY.en;
  return page("MaxBack", t.unsub_done, t.unsub_btn);
}

export async function handleMail(p, req, env, ctx, url) {
  if (p === "/api/subscribe" && req.method === "POST") return subscribe(req, env, ctx);
  if (p === "/api/unsub") return unsub(req, env, url);
  if (!["/api/subscribers", "/api/mail-preview", "/api/mail-test", "/api/mail-run"].includes(p)) return null;
  if (!(await isAdmin(req, env))) return json({ error: "Unauthorized" }, 401);
  const lang = LANGS.includes(url.searchParams.get("lang")) ? url.searchParams.get("lang") : "en";
  const step = Math.min(4, Math.max(0, parseInt(url.searchParams.get("step") || "0", 10) || 0));
  if (p === "/api/subscribers") {
    const counts = await env.DB.prepare("SELECT status,lang,count(*) AS n FROM subscribers GROUP BY status,lang").all();
    const steps = await env.DB.prepare("SELECT step,sum(ok) AS sent,sum(1-ok) AS failed FROM email_log GROUP BY step").all();
    const { results } = await env.DB.prepare("SELECT id,email,lang,src,country,step,status,sent,next_at,last_error,created_at FROM subscribers ORDER BY id DESC LIMIT 300").all();
    return json({ counts: counts.results, steps: steps.results, subscribers: results });
  }
  if (p === "/api/mail-preview") {
    const m = await render(env, lang, step, "preview@example.com");
    return new Response(m.html, { headers: { "content-type": "text/html; charset=utf-8", "x-subject": encodeURIComponent(m.subject) } });
  }
  if (p === "/api/mail-run" && req.method === "POST") return json(await runDue(env));
  if (p === "/api/mail-test" && req.method === "POST") {
    const to = (url.searchParams.get("to") || "").trim();
    if (!EMAIL_RE.test(to)) return json({ error: "bad to" }, 400);
    return json(await sendStep(env, { email: to, lang }, step));
  }
  return json({ error: "Method not allowed" }, 405);
}
