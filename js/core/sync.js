// Synchronisation entre appareils (PC, tablette, espace web) par Internet.
//
// Chaque appareil garde ses données (base du PC, mémoire du téléphone / de la tablette) et les échange
// avec un espace en ligne (Supabase, hébergé en France), protégé par le CODE DE L'UNITÉ : seule son
// empreinte est gardée en ligne ; sans le code, rien n'est lisible.
//
// Fonctionnement (toutes les 15 s, et quelques secondes après chaque modification) :
//  1. recevoir ce qui a changé ailleurs et l'appliquer ici (via l'API locale : l'écran se met à jour) ;
//  2. comparer les données locales à l'état déjà synchronisé et envoyer ce qui a changé ici.
// Sans réseau, les modifications attendent. Deux appareils qui modifient le même élément (même coureur,
// même poste…) : la modification la plus récente l'emporte. Éléments : épreuves, circuits, catégories,
// coureurs, lectures de puces, réglages (circuits, barèmes, balises et leur position, boîtiers).
import { api } from './api.js';
import { bus } from './bus.js';

const URL_BASE = 'https://mwjfhavvoiafjueecopg.supabase.co/rest/v1/rpc/';
const PUBLIC_KEY = 'sb_publishable_bSHVvH6jhydexPZ5Q1XxjQ_Rl0ra3rq'; // clé publique (accès limité aux fonctions protégées par le code)
const CONF_KEY = 'p3ops.sync';
const STATE_KEY = 'p3ops.sync.etat';
const DOC_KINDS = ['course', 'class', 'competitor', 'card'];
const SETTINGS = { circuits: ['circuit', (x) => x.id], baremes: ['bareme', (x) => x.id], balises: ['balise', (x) => x.code], boitiers: ['boitier', (x) => x.serial] };
const PERIOD = 15000;
// Ancien nom provisoire (versions du 30/11/2026 matin) : jamais renvoyé, jamais appliqué
const PLACEHOLDER = 'Course (synchronisation en cours)';

export const sync = { status: 'off', message: '', lastAt: null, pending: 0, device: null };

// --- Configuration (par appareil) -------------------------------------------------------------------------
function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key, v) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {}
}
export function syncConfig() {
  return readJson(CONF_KEY, null);
}
function emit(status, message = '') {
  sync.status = status;
  sync.message = message;
  bus.emit('sync', { ...sync });
}

async function rpc(fn, body) {
  const res = await fetch(URL_BASE + fn, {
    method: 'POST',
    headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {}
  if (!res.ok) {
    const err = new Error(data?.message === 'code_invalide' ? 'Code de l’unité incorrect.' : data?.message || `Erreur ${res.status}`);
    err.code = data?.message;
    throw err;
  }
  return data;
}

/** Le code de l'unité a-t-il déjà été choisi (premier appareil) ? */
export async function remoteStatus() {
  return rpc('cop3ops_status', {});
}

/** Premier appareil : choisir le code de l'unité. Autres appareils : le saisir (vérifié en ligne). */
export async function setupSync({ code, deviceName, create = false }) {
  code = String(code || '').trim();
  if (code.length < 10) throw new Error('Le code doit faire au moins 10 caractères.');
  if (create) {
    const ok = await rpc('cop3ops_init', { k: code });
    if (!ok) throw new Error('Un code a déjà été choisi pour l’unité : saisissez-le.');
  } else {
    await rpc('cop3ops_pull', { k: code, since: 9e15, max_rows: 1 }); // vérifie le code
  }
  const prev = syncConfig();
  const device = prev?.device || `${(deviceName || 'Appareil').slice(0, 40)} · ${Math.random().toString(36).slice(2, 8)}`;
  writeJson(CONF_KEY, { code, device, name: deviceName || 'Appareil', on: true });
  startSync();
  return syncNow();
}

/** Arrête la synchronisation sur cet appareil (les données restent ici). */
export function stopSync() {
  const c = syncConfig();
  if (c) writeJson(CONF_KEY, { ...c, on: false });
  clearInterval(timer);
  timer = null;
  emit('off', 'Synchronisation arrêtée sur cet appareil.');
}

// --- Empreintes (pour savoir ce qui a changé) ----------------------------------------------------------------
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
function hash(v) {
  const s = stable(v);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${s.length.toString(36)}`;
}
const itemKey = (eventId, kind, id) => `${eventId}|${kind}|${id}`;

/** Tous les éléments locaux : Map clé → { event_id, kind, id, data }. */
async function localItems(state) {
  const items = new Map();
  const add = (event_id, kind, id, data) => items.set(itemKey(event_id, kind, String(id)), { event_id, kind, id: String(id), data });
  const settings = await api.getSettings();
  for (const [key, [kind, idOf]] of Object.entries(SETTINGS))
    for (const x of Array.isArray(settings[key]) ? settings[key] : []) if (idOf(x) != null) add('', kind, idOf(x), x);
  const events = await api.listEvents();
  for (const e of events) {
    const eid = e.event.id;
    // épreuve inchangée depuis la dernière fois : on reprend la liste connue (pas de relecture)
    const known = state.eventCache?.[eid];
    if (known && known.rev === e.rev) {
      for (const k of known.keys) items.set(k, { cached: true, key: k });
      continue;
    }
    const full = await api.getEvent(eid);
    const keys = [];
    const ev = { ...full.event };
    add(eid, 'event', eid, ev);
    keys.push(itemKey(eid, 'event', eid));
    for (const kind of DOC_KINDS)
      for (const d of full.docs?.[kind] || []) {
        add(eid, kind, d.id, d);
        keys.push(itemKey(eid, kind, d.id));
      }
    state.eventCache = { ...(state.eventCache || {}), [eid]: { rev: full.rev ?? e.rev, keys, fresh: true } };
  }
  for (const eid of Object.keys(state.eventCache || {})) if (!events.some((e) => e.event.id === eid)) delete state.eventCache[eid];
  return items;
}

// --- Appliquer ici ce qui vient d'ailleurs --------------------------------------------------------------------
let applying = false;
async function applyRemote(rows, state) {
  const byEvent = new Map();
  const settingRows = [];
  for (const r of rows) {
    if (r.event_id === '') settingRows.push(r);
    else {
      if (!byEvent.has(r.event_id)) byEvent.set(r.event_id, []);
      byEvent.get(r.event_id).push(r);
    }
  }
  applying = true;
  try {
    // Réglages : fusion élément par élément dans les listes locales
    if (settingRows.length) {
      const settings = await api.getSettings();
      for (const [key, [kind, idOf]] of Object.entries(SETTINGS)) {
        const mine = settingRows.filter((r) => r.kind === kind);
        if (!mine.length) continue;
        const list = new Map((Array.isArray(settings[key]) ? settings[key] : []).map((x) => [String(idOf(x)), x]));
        for (const r of mine) {
          if (r.deleted) list.delete(r.id);
          else list.set(r.id, r.data);
          state.hashes[itemKey('', kind, r.id)] = r.deleted ? 'x' : hash(r.data);
        }
        await api.putSetting(key, [...list.values()]);
      }
      bus.emit('sync-settings', {});
    }
    // Épreuves
    const local = new Map((await api.listEvents()).map((e) => [e.event.id, e]));
    state.orphans ||= {};
    for (let [eid, list] of byEvent) {
      // éléments reçus plus tôt dont l'épreuve n'était pas encore arrivée
      if (state.orphans[eid]) {
        list = [...state.orphans[eid], ...list];
        delete state.orphans[eid];
      }
      let evRow = list.filter((r) => r.kind === 'event').pop();
      if (evRow && !evRow.deleted && evRow.data?.name === PLACEHOLDER) {
        // épreuve provisoire d'une ancienne version : on garde l'épreuve locale telle quelle
        list = list.filter((r) => r !== evRow);
        evRow = null;
      }
      if (evRow?.deleted) {
        if (local.has(eid)) await api.deleteEvent(eid);
        for (const r of list) state.hashes[itemKey(eid, r.kind, r.id)] = 'x';
        delete state.eventCache?.[eid];
        continue;
      }
      if (!local.has(eid)) {
        if (!evRow) {
          // l'épreuve elle-même n'est pas encore arrivée : ses éléments l'attendent
          state.orphans[eid] = list;
          continue;
        }
        await api.importEvent({ format: 'balise-epreuve', version: 1, event: { ...evRow.data, id: eid }, docs: {} });
      }
      const ops = [];
      for (const r of list) {
        if (r.kind === 'event') ops.push({ op: 'put', kind: 'event', id: eid, data: { ...r.data, id: eid } });
        else if (DOC_KINDS.includes(r.kind)) ops.push(r.deleted ? { op: 'del', kind: r.kind, id: r.id } : { op: 'put', kind: r.kind, id: r.id, data: { ...r.data, id: r.id } });
        state.hashes[itemKey(eid, r.kind, r.id)] = r.deleted ? 'x' : hash(r.kind === 'event' ? { ...r.data, id: eid } : { ...r.data, id: r.id });
      }
      for (let i = 0; i < ops.length; i += 400) await api.sendOps(eid, 'synchronisation', ops.slice(i, i + 400));
      delete state.eventCache?.[eid]; // relue au prochain passage
    }
  } finally {
    applying = false;
  }
}

// --- Cycle de synchronisation -----------------------------------------------------------------------------
let running = null;
let timer = null;
let soon = null;

export function syncNow() {
  if (running) return running;
  running = (async () => {
    const conf = syncConfig();
    if (!conf?.on) return emit('off');
    if (!navigator.onLine) return emit('offline', 'Pas de réseau : les modifications partiront au retour du réseau.');
    sync.device = conf.device;
    const state = readJson(STATE_KEY, { lastSeq: 0, hashes: {}, eventCache: {} });
    state.hashes ||= {};
    emit('syncing');
    try {
      // 1. Recevoir (toutes les pages, puis appliquer en une fois : une épreuve et ses éléments ensemble)
      const received = [];
      let since = state.lastSeq;
      for (let guard = 0; guard < 200; guard++) {
        const rows = await rpc('cop3ops_pull', { k: conf.code, since, max_rows: 2000 });
        if (!rows.length) break;
        received.push(...rows);
        since = Math.max(since, ...rows.map((r) => Number(r.seq)));
        if (rows.length < 2000) break;
      }
      const others = received.filter((r) => r.device !== conf.device);
      if (others.length) await applyRemote(others, state);
      state.lastSeq = since;
      writeJson(STATE_KEY, state);
      // 2. Envoyer ce qui a changé ici
      const items = await localItems(state);
      const now = new Date().toISOString();
      const out = [];
      const seen = new Set();
      for (const [k, it] of items) {
        seen.add(k);
        if (it.cached) continue;
        if (it.kind === 'event' && it.data?.name === PLACEHOLDER) continue;
        const h = hash(it.data);
        if (state.hashes[k] !== h) {
          out.push({ event_id: it.event_id, kind: it.kind, id: it.id, data: it.data, deleted: false, updated_at: now, _h: h, _k: k });
        }
      }
      for (const [k, h] of Object.entries(state.hashes)) {
        if (h === 'x' || seen.has(k)) continue;
        const [event_id, kind, id] = k.split('|');
        out.push({ event_id, kind, id, data: null, deleted: true, updated_at: now, _h: 'x', _k: k });
      }
      sync.pending = out.length;
      for (let i = 0; i < out.length; i += 500) {
        const batch = out.slice(i, i + 500);
        await rpc('cop3ops_push', { k: conf.code, device: conf.device, items: batch.map(({ _h, _k, ...x }) => x) });
        for (const x of batch) state.hashes[x._k] = x._h;
        sync.pending = Math.max(0, out.length - i - batch.length);
        writeJson(STATE_KEY, state);
      }
      sync.lastAt = Date.now();
      sync.pending = 0;
      writeJson(STATE_KEY, state);
      emit('ok', out.length ? `${out.length} modification${out.length > 1 ? 's' : ''} envoyée${out.length > 1 ? 's' : ''}` : 'À jour');
    } catch (e) {
      if (e.code === 'code_invalide') {
        stopSync();
        emit('error', 'Code de l’unité refusé : saisissez-le à nouveau (menu Synchronisation).');
      } else emit('error', navigator.onLine ? `Synchronisation impossible : ${e.message}` : 'Pas de réseau.');
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Une modification vient d'être faite ici : synchronisation dans quelques secondes. */
export function syncSoon(ms = 3000) {
  if (applying || !syncConfig()?.on) return;
  clearTimeout(soon);
  soon = setTimeout(syncNow, ms);
}

export function startSync() {
  if (!syncConfig()?.on) return emit('off');
  if (timer) return;
  timer = setInterval(() => document.visibilityState === 'visible' && syncNow(), PERIOD);
  addEventListener('online', () => syncNow());
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncNow());
  // Toute écriture locale déclenche une synchronisation rapide
  for (const fn of ['sendOps', 'createEvent', 'importEvent', 'deleteEvent', 'putSetting']) {
    const orig = api[fn];
    if (orig.__sync) continue;
    api[fn] = async (...args) => {
      const r = await orig(...args);
      syncSoon();
      return r;
    };
    api[fn].__sync = true;
  }
  syncNow();
}
