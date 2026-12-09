// Relatiekaart – API (Cloudflare Worker + D1)

const SESSION_DAYS = 30;
const enc = new TextEncoder();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => toHex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return toHex(bits);
}

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Het wachtwoord moet minstens 8 tekens hebben.');
}

function cookieToken(req) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)rk_session=([a-f0-9]+)/);
  return m ? m[1] : null;
}

async function createSession(env, userId) {
  const token = randomHex(32);
  const expires = Date.now() + SESSION_DAYS * 86400000;
  await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').bind(token, userId, expires).run();
  return `rk_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

async function currentUser(req, env) {
  const token = cookieToken(req);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.id, u.username, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`
  ).bind(token, Date.now()).first();
}

const str = (v, max = 100000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const dateOrNull = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

async function body(req) {
  try { return await req.json(); } catch { throw new HttpError(400, 'Ongeldige gegevens.'); }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await route(req, env, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Er ging iets mis op de server.' }, 500);
    }
  },
};

async function route(req, env, url) {
  const path = url.pathname.replace(/\/+$/, '');
  const method = req.method;
  const DB = env.DB;

  // ---------- zonder inloggen ----------
  if (path === '/api/status' && method === 'GET') {
    const count = await DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
    const user = count ? await currentUser(req, env) : null;
    return json({ setupNeeded: count === 0, user });
  }

  if (path === '/api/setup' && method === 'POST') {
    const count = await DB.prepare('SELECT COUNT(*) AS n FROM users').first('n');
    if (count > 0) throw new HttpError(403, 'De beheerder is al aangemaakt.');
    const b = await body(req);
    const username = str(b.username, 50), name = str(b.name, 100) || username;
    if (!username) throw new HttpError(400, 'Vul een gebruikersnaam in.');
    checkPassword(b.password);
    const salt = randomHex(16);
    const hash = await hashPassword(b.password, salt);
    const r = await DB.prepare("INSERT INTO users (username, name, pw_hash, pw_salt, role) VALUES (?, ?, ?, ?, 'admin') RETURNING id")
      .bind(username, name, hash, salt).first();
    const cookie = await createSession(env, r.id);
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }

  if (path === '/api/login' && method === 'POST') {
    const b = await body(req);
    const u = await DB.prepare('SELECT * FROM users WHERE username = ? AND active = 1').bind(str(b.username, 50)).first();
    const ok = u && (await hashPassword(String(b.password || ''), u.pw_salt)) === u.pw_hash;
    if (!ok) throw new HttpError(401, 'Gebruikersnaam of wachtwoord klopt niet.');
    await DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
    const cookie = await createSession(env, u.id);
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }

  if (path === '/api/logout' && method === 'POST') {
    const token = cookieToken(req);
    if (token) await DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
    return json({ ok: true }, 200, { 'set-cookie': 'rk_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
  }

  // ---------- vanaf hier: ingelogd ----------
  const user = await currentUser(req, env);
  if (!user) throw new HttpError(401, 'Je bent niet (meer) ingelogd.');
  const isAdmin = user.role === 'admin';
  const needAdmin = () => { if (!isAdmin) throw new HttpError(403, 'Alleen de beheerder mag dit.'); };

  if (path === '/api/data' && method === 'GET') {
    const [l, v, a] = await DB.batch([
      DB.prepare('SELECT * FROM locations ORDER BY name COLLATE NOCASE'),
      DB.prepare('SELECT id, location_id, date, text, author_id, author_name, sort, created_at FROM visits'),
      DB.prepare('SELECT * FROM actions'),
    ]);
    return json({ locations: l.results, visits: v.results, actions: a.results });
  }

  if (path === '/api/password' && method === 'POST') {
    const b = await body(req);
    const u = await DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
    if ((await hashPassword(String(b.current || ''), u.pw_salt)) !== u.pw_hash) throw new HttpError(400, 'Je huidige wachtwoord klopt niet.');
    checkPassword(b.password);
    const salt = randomHex(16);
    await DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(await hashPassword(b.password, salt), salt, user.id).run();
    return json({ ok: true });
  }

  // --- adressen ---
  if (path === '/api/locations' && method === 'POST') {
    const b = await body(req);
    const name = str(b.name, 300);
    if (!name) throw new HttpError(400, 'Vul een naam in.');
    const r = await DB.prepare('INSERT INTO locations (name, category, lat, lng, info, address, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *')
      .bind(name, str(b.category, 300), num(b.lat), num(b.lng), str(b.info), str(b.address, 500), user.name).first();
    return json(r);
  }
  let m = path.match(/^\/api\/locations\/(\d+)$/);
  if (m && method === 'PUT') {
    const b = await body(req);
    const name = str(b.name, 300);
    if (!name) throw new HttpError(400, 'Vul een naam in.');
    const r = await DB.prepare(
      'UPDATE locations SET name = ?, category = ?, lat = ?, lng = ?, info = ?, address = ?, updated_at = CURRENT_TIMESTAMP, updated_by = ? WHERE id = ? RETURNING *'
    ).bind(name, str(b.category, 300), num(b.lat), num(b.lng), str(b.info), str(b.address, 500), user.name, Number(m[1])).first();
    if (!r) throw new HttpError(404, 'Adres niet gevonden.');
    return json(r);
  }
  if (m && method === 'DELETE') {
    needAdmin();
    const id = Number(m[1]);
    await DB.batch([
      DB.prepare('DELETE FROM visits WHERE location_id = ?').bind(id),
      DB.prepare('DELETE FROM actions WHERE location_id = ?').bind(id),
      DB.prepare('DELETE FROM locations WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }

  // Adressen in één keer opslaan (na opzoeken bij de coördinaten)
  if (path === '/api/addresses' && method === 'POST') {
    needAdmin();
    const b = await body(req);
    const items = (Array.isArray(b.items) ? b.items : []).slice(0, 40);
    if (items.length) await DB.batch(items.map((it) => DB.prepare('UPDATE locations SET address = ? WHERE id = ?').bind(str(it.address, 500), Number(it.id))));
    return json({ ok: true });
  }

  // --- bezoekverslagen ---
  if (path === '/api/visits' && method === 'POST') {
    const b = await body(req);
    const text = str(b.text);
    if (!text) throw new HttpError(400, 'Het verslag is leeg.');
    const locId = Number(b.location_id);
    const r = await DB.prepare(
      `INSERT INTO visits (location_id, date, text, author_id, author_name, sort)
       VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM visits WHERE location_id = ?)) RETURNING *`
    ).bind(locId, dateOrNull(b.date), text, user.id, user.name, locId).first();
    return json(r);
  }
  m = path.match(/^\/api\/visits\/(\d+)$/);
  if (m && (method === 'PUT' || method === 'DELETE')) {
    const v = await DB.prepare('SELECT * FROM visits WHERE id = ?').bind(Number(m[1])).first();
    if (!v) throw new HttpError(404, 'Verslag niet gevonden.');
    if (!isAdmin && v.author_id !== user.id) throw new HttpError(403, 'Je kunt alleen je eigen verslagen aanpassen.');
    if (method === 'DELETE') {
      await DB.prepare('DELETE FROM visits WHERE id = ?').bind(v.id).run();
      return json({ ok: true });
    }
    const b = await body(req);
    const text = str(b.text);
    if (!text) throw new HttpError(400, 'Het verslag is leeg.');
    const r = await DB.prepare('UPDATE visits SET date = ?, text = ? WHERE id = ? RETURNING *').bind(dateOrNull(b.date), text, v.id).first();
    return json(r);
  }

  // --- actiepunten ---
  if (path === '/api/actions' && method === 'POST') {
    const b = await body(req);
    const text = str(b.text, 2000);
    if (!text) throw new HttpError(400, 'Het actiepunt is leeg.');
    const r = await DB.prepare('INSERT INTO actions (location_id, date, text, created_by) VALUES (?, ?, ?, ?) RETURNING *')
      .bind(Number(b.location_id), new Date().toISOString().slice(0, 10), text, user.name).first();
    return json(r);
  }
  m = path.match(/^\/api\/actions\/(\d+)$/);
  if (m && method === 'PUT') {
    const b = await body(req);
    const done = b.done ? 1 : 0;
    const r = await DB.prepare(
      'UPDATE actions SET done = ?, done_by = ?, done_at = ? WHERE id = ? RETURNING *'
    ).bind(done, done ? user.name : null, done ? new Date().toISOString().slice(0, 10) : null, Number(m[1])).first();
    if (!r) throw new HttpError(404, 'Actiepunt niet gevonden.');
    return json(r);
  }
  if (m && method === 'DELETE') {
    await DB.prepare('DELETE FROM actions WHERE id = ?').bind(Number(m[1])).run();
    return json({ ok: true });
  }

  // --- beheer: gebruikers ---
  if (path === '/api/users' && method === 'GET') {
    needAdmin();
    const r = await DB.prepare('SELECT id, username, name, role, active, created_at FROM users ORDER BY name COLLATE NOCASE').all();
    return json(r.results);
  }
  if (path === '/api/users' && method === 'POST') {
    needAdmin();
    const b = await body(req);
    const username = str(b.username, 50), name = str(b.name, 100) || username;
    if (!username) throw new HttpError(400, 'Vul een gebruikersnaam in.');
    checkPassword(b.password);
    const exists = await DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (exists) throw new HttpError(400, 'Die gebruikersnaam bestaat al.');
    const salt = randomHex(16);
    await DB.prepare('INSERT INTO users (username, name, pw_hash, pw_salt, role) VALUES (?, ?, ?, ?, ?)')
      .bind(username, name, await hashPassword(b.password, salt), salt, b.role === 'admin' ? 'admin' : 'user').run();
    return json({ ok: true });
  }
  m = path.match(/^\/api\/users\/(\d+)$/);
  if (m && method === 'PUT') {
    needAdmin();
    const id = Number(m[1]);
    const b = await body(req);
    if (id === user.id && (b.active === false || b.role === 'user')) throw new HttpError(400, 'Je kunt jezelf niet blokkeren of je beheerrechten afnemen.');
    if (b.password) {
      checkPassword(b.password);
      const salt = randomHex(16);
      await DB.batch([
        DB.prepare('UPDATE users SET pw_hash = ?, pw_salt = ? WHERE id = ?').bind(await hashPassword(b.password, salt), salt, id),
        DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      ]);
    }
    if (b.active !== undefined) {
      await DB.prepare('UPDATE users SET active = ? WHERE id = ?').bind(b.active ? 1 : 0, id).run();
      if (!b.active) await DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
    }
    if (b.role === 'admin' || b.role === 'user') await DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role, id).run();
    return json({ ok: true });
  }
  if (m && method === 'DELETE') {
    needAdmin();
    const id = Number(m[1]);
    if (id === user.id) throw new HttpError(400, 'Je kunt jezelf niet verwijderen.');
    await DB.batch([
      DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
      DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }

  // --- beheer: importeren (in kleine porties, zie app.js) ---
  if (path === '/api/import' && method === 'POST') {
    needAdmin();
    const b = await body(req);
    const items = Array.isArray(b.items) ? b.items : [];
    if (b.replace) {
      await DB.batch([DB.prepare('DELETE FROM visits'), DB.prepare('DELETE FROM actions'), DB.prepare('DELETE FROM locations')]);
    }
    let nextId = ((await DB.prepare('SELECT MAX(id) AS m FROM locations').first('m')) || 0) + 1;
    const stmts = [];
    for (const it of items) {
      const id = nextId++;
      stmts.push(DB.prepare('INSERT INTO locations (id, name, category, lat, lng, info, address, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, str(it.name, 300) || '(zonder naam)', str(it.category, 300), num(it.lat), num(it.lng), str(it.info), str(it.address, 500), 'import'));
      (it.visits || []).forEach((v, i) => {
        if (str(v.text)) stmts.push(DB.prepare('INSERT INTO visits (location_id, date, text, author_name, sort) VALUES (?, ?, ?, ?, ?)')
          .bind(id, dateOrNull(v.date), str(v.text), 'import', i + 1));
      });
      (it.actions || []).forEach((a) => {
        if (str(a.text)) stmts.push(DB.prepare('INSERT INTO actions (location_id, date, text, created_by) VALUES (?, ?, ?, ?)')
          .bind(id, dateOrNull(a.date), str(a.text, 2000), 'import'));
      });
    }
    if (stmts.length) await DB.batch(stmts);
    return json({ ok: true, added: items.length });
  }

  // --- export naar KML ---
  if (path === '/api/export' && method === 'GET') {
    const short = url.searchParams.get('kort') === '1';
    const [l, v] = await DB.batch([
      DB.prepare('SELECT * FROM locations ORDER BY category, name COLLATE NOCASE'),
      DB.prepare("SELECT * FROM visits ORDER BY location_id, CASE WHEN date IS NULL THEN 0 ELSE 1 END, date, sort"),
    ]);
    const byLoc = {};
    for (const x of v.results) (byLoc[x.location_id] ||= []).push(x);
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const cdata = (s) => '<![CDATA[' + String(s).replace(/]]>/g, ']]]]><![CDATA[>') + ']]>';
    const folders = {};
    for (const loc of l.results) (folders[loc.category || 'Zonder categorie'] ||= []).push(loc);
    let out = '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n<name>Relatiekaart</name>\n';
    for (const [cat, locs] of Object.entries(folders)) {
      out += `<Folder>\n<name>${esc(cat)}</name>\n`;
      for (const loc of locs) {
        const parts = [];
        if (loc.info) parts.push(loc.info);
        for (const x of byLoc[loc.id] || []) {
          // Verslagen uit de app krijgen datum en schrijver ervoor; geïmporteerde hebben die al in de tekst.
          parts.push(x.author_name === 'import' ? x.text : `${x.date || ''} ${x.author_name || ''}:\n${x.text}`.trim());
        }
        const addr = loc.address ? `Adres: ${loc.address}` : '';
        let full = [addr, ...parts].filter(Boolean).join('\n\n');
        if (short) {
          // Versie voor Google My Maps: adres + info + zoveel mogelijk nieuwste verslagen,
          // maar nooit langer dan MAX tekens, zodat My Maps niets afkapt.
          const MAX = 2000;
          const recent = [...(byLoc[loc.id] || [])].reverse()
            .map((x) => (x.author_name === 'import' ? x.text : `${x.date || ''} ${x.author_name || ''}:\n${x.text}`.trim()));
          const kept = [addr, loc.info].filter(Boolean);
          let skipped = 0;
          for (const t of recent) {
            if ([...kept, t].join('\n\n').length <= MAX) kept.push(t); else skipped++;
          }
          full = kept.join('\n\n');
          if (full.length > MAX) full = full.slice(0, MAX).replace(/\s+\S*$/, '') + ' …';
          if (skipped) full += `\n\n(${skipped} oudere verslag${skipped > 1 ? 'en' : ''} staan in de app)`;
          full += `${full ? '\n\n' : ''}Volledige historie: ${url.origin}`;
        }
        const desc = full.replace(/\n/g, '<br>');
        out += `<Placemark>\n<name>${esc(loc.name)}</name>\n`;
        if (desc) out += `<description>${cdata(desc)}</description>\n`;
        if (loc.lat !== null && loc.lng !== null) out += `<Point><coordinates>${loc.lng},${loc.lat},0</coordinates></Point>\n`;
        out += '</Placemark>\n';
      }
      out += '</Folder>\n';
    }
    out += '</Document>\n</kml>\n';
    return new Response(out, {
      headers: {
        'content-type': 'application/vnd.google-earth.kml+xml; charset=utf-8',
        'content-disposition': `attachment; filename="relatiekaart${short ? '-kort' : ''}-${new Date().toISOString().slice(0, 10)}.kml"`,
        'cache-control': 'no-store',
      },
    });
  }

  throw new HttpError(404, 'Onbekende opdracht.');
}
