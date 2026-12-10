// Calcul des résultats : contrôle du circuit, temps, classements, temps intermédiaires.
//
// Deux types d'épreuve :
//  - classique (event.mode absent ou 'classic') : postes à poinçonner dans l'ordre, PM si poste manquant ;
//  - au score militaire (event.mode === 'score') : balises dans n'importe quel ordre, 1re balise imposée,
//    note /20 calculée avec le barème (voir scoring.js), regroupement par section.
import { DAY, HALF_DAY, fmtClock, resolve12h } from '../core/time.js';
import { compareText } from '../core/util.js';
import { computeNote, scoringOf } from './scoring.js';

export const STATUS_LABEL = {
  OK: 'OK',
  MP: 'PM',
  DNF: 'Abandon',
  DNS: 'Non partant',
  DSQ: 'Disqualifié',
  RUN: 'En course',
};

export const STATUS_TITLE = {
  OK: 'Classé',
  MP: 'Poste manquant',
  DNF: "Abandon (pas d'arrivée)",
  DNS: 'Non partant',
  DSQ: 'Disqualifié',
  RUN: 'Pas encore arrivé',
};

export const IOF_STATUS = {
  OK: 'OK',
  MP: 'MissingPunch',
  DNF: 'DidNotFinish',
  DNS: 'DidNotStart',
  DSQ: 'Disqualified',
  RUN: 'Active',
};

const STATUS_ORDER = { OK: 0, MP: 2, DNF: 3, DSQ: 4, RUN: 5, DNS: 6 };

export const isScoreMode = (event) => event?.mode === 'score';

/** Heures d'une lecture ramenées sur la journée (gestion des SI-Card 5 sur 12 h). */
export function cardTimes(read, zeroTime) {
  const conv = (t) => (t == null ? null : read.h24 ? t : resolve12h(t, zeroTime));
  return {
    start: conv(read.start),
    finish: conv(read.finish),
    check: conv(read.check),
    clear: conv(read.clear),
    punches: (read.punches || []).map((p) => ({ code: p.code, time: conv(p.time) })),
  };
}

/** Recherche les postes du circuit, dans l'ordre, parmi les poinçons. */
export function matchCourse(punches, controls) {
  const used = new Array(punches.length).fill(false);
  const found = [];
  let idx = 0;
  for (const code of controls) {
    let j = idx;
    while (j < punches.length && punches[j].code !== code) j++;
    if (j < punches.length) {
      found.push(j);
      used[j] = true;
      idx = j + 1;
    } else {
      found.push(-1);
    }
  }
  return { found, used, missing: controls.filter((_, i) => found[i] < 0) };
}

/** Balises d'un circuit au score : chaque balise compte une fois, dans n'importe quel ordre. */
export function matchScore(punches, controls) {
  const set = new Set(controls);
  const seen = new Set();
  const valid = [];
  const extra = [];
  for (const p of punches) {
    if (set.has(p.code) && !seen.has(p.code)) {
      seen.add(p.code);
      valid.push(p);
    } else extra.push(p);
  }
  const missing = [...set].filter((c) => !seen.has(c));
  return { valid, extra, missing, total: set.size };
}

// --- Circuit FG2 -----------------------------------------------------------------------------
// Une boucle imposée (ex. 110, 117, 101) à parcourir `laps` fois dans l'ordre, puis, sans interruption,
// les balises du circuit attribué au coureur (variants[n - 1]), dans n'importe quel ordre.
// Les autres poinçons ne comptent pas (ni bonus, ni pénalité).

export const isFg2Course = (course) => course?.kind === 'fg2';

/** Circuit FG2 de l'épreuve ouverte (ou null : épreuve FG1 ou classique). */
export function fg2CourseOf(s) {
  if (!isScoreMode(s?.event)) return null;
  return [...(s.courses?.values() || [])].find(isFg2Course) || null;
}

/** Libellé du circuit attribué : « Circuit 3 (32-39-41) ». */
export function fg2CircuitLabel(course, value) {
  const v = fg2Variant(course, value);
  if (!v) return value != null && value !== '' ? `Circuit ${value} (inconnu)` : 'Circuit non attribué';
  return `Circuit ${v.n} (${v.controls.join('-')})`;
}

/** Séquence imposée complète : la boucle répétée `laps` fois. */
export function fg2Sequence(course) {
  const loop = (course?.loop || []).map(Number);
  const laps = Math.max(1, Number(course?.laps) || 1);
  return Array.from({ length: laps }, () => loop).flat();
}

const sortedKey = (codes) => [...codes].map(Number).sort((a, b) => a - b).join(',');

/**
 * Circuit attribué : numéro (1, 2…) ou liste de balises (« 34-43-45 »).
 * Renvoie { n, controls } ou null si la valeur ne correspond à aucun circuit.
 */
export function fg2Variant(course, value) {
  const variants = course?.variants || [];
  const txt = String(value ?? '').trim();
  if (!txt) return null;
  if (/^\d+$/.test(txt) && Number(txt) <= 99) {
    const n = Number(txt);
    return n >= 1 && n <= variants.length ? { n, controls: variants[n - 1].map(Number) } : null;
  }
  const key = sortedKey(txt.split(/\D+/).filter(Boolean));
  const i = variants.findIndex((v) => sortedKey(v) === key);
  return i >= 0 ? { n: i + 1, controls: variants[i].map(Number) } : null;
}

/**
 * Contrôle FG2 d'une puce. On cherche le meilleur découpage des poinçons : d'abord la séquence imposée
 * (dans l'ordre, des poinçons peuvent manquer), puis les balises du circuit (dans n'importe quel ordre).
 * Une balise du circuit poinçonnée avant la fin des boucles ne compte pas.
 * Renvoie { faults, loopFound: [index|-1], circuitFound: [index|-1], loopMissing: [{code, lap}],
 *           circuitMissing: [code], early: [code], valid: [punch], extra: [punch] }.
 */
export function matchFg2(punches, seq, circuit, loopSize = seq.length) {
  const codes = punches.map((p) => p.code);
  const m = seq.length;
  const n = codes.length;
  // dp[i][j] : plus longue sous-suite commune entre seq[0..i) et codes[0..j)
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) dp[i][j] = seq[i - 1] === codes[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  }
  const circuitAfter = (k) => {
    const rest = new Set(codes.slice(k));
    return circuit.filter((c) => rest.has(c)).length;
  };
  let best = 0;
  let bestFaults = Infinity;
  for (let k = 0; k <= n; k++) {
    const f = m - dp[m][k] + (circuit.length - circuitAfter(k));
    if (f < bestFaults) {
      bestFaults = f;
      best = k;
    }
  }
  // Poinçons retenus pour la séquence imposée (dans les poinçons [0, best)). À nombre égal, ce sont les
  // dernières balises de la séquence qui sont déclarées manquantes : une boucle faite une seule fois
  // laisse manquer la 2e boucle, pas la 1re.
  const loopFound = new Array(m).fill(-1);
  for (let i = m, j = best; i > 0 && j > 0; ) {
    if (dp[i - 1][j] === dp[i][j]) i--;
    else if (seq[i - 1] === codes[j - 1] && dp[i][j] === dp[i - 1][j - 1] + 1) {
      loopFound[i - 1] = j - 1;
      i--;
      j--;
    } else j--;
  }
  const circuitFound = circuit.map((c) => codes.indexOf(c, best));
  const used = new Set([...loopFound, ...circuitFound].filter((j) => j >= 0));
  const lapSize = Math.max(1, loopSize || m);
  return {
    faults: bestFaults,
    loopFound,
    circuitFound,
    loopMissing: loopFound.map((j, i) => (j < 0 ? { code: seq[i], lap: Math.floor(i / lapSize) + 1 } : null)).filter(Boolean),
    circuitMissing: circuit.filter((_, i) => circuitFound[i] < 0),
    early: circuit.filter((c, i) => circuitFound[i] < 0 && codes.slice(0, best).includes(c)),
    valid: [...used].sort((a, b) => a - b).map((j) => punches[j]),
    extra: punches.filter((_, j) => !used.has(j)),
  };
}

/** Libellé du statut : « Sans temps » plutôt que « PM » quand aucun poste ne manque (départ/arrivée en cause). */
export function statusLabel(res) {
  if (res.status === 'MP' && res.missing.length === 0) return 'Sans temps';
  return STATUS_LABEL[res.status];
}

/** Raison courte d'une absence de note (écran public, listes) : « Sans départ », « Arrivée avant départ »… */
export function shortReason(res) {
  if (res.status === 'DNF') return 'Sans arrivée';
  if (res.status !== 'MP') return '';
  const w = res.warnings.find((x) => x !== 'Aucune catégorie' && x !== 'Heure corrigée manuellement') || '';
  if (w.startsWith('Heure de départ inconnue')) return 'Sans départ';
  if (w.startsWith("Heure d'arrivée")) return 'Arrivée avant départ';
  if (w.startsWith('Aucun circuit')) return 'Sans circuit';
  return w;
}

/** Détail lisible des balises fautives FG2 : « 101 (2e boucle), 45 ». */
export function fg2FaultText(f) {
  const lap = (n) => (n === 1 ? '1re' : `${n}e`);
  return [
    ...f.loopMissing.map((x) => (f.laps > 1 ? `${x.code} (${lap(x.lap)} boucle)` : String(x.code))),
    ...f.circuitMissing.map((c) => (f.early.includes(c) ? `${c} (avant la fin des boucles)` : String(c))),
  ].join(', ');
}

/** Résultat d'un coureur. */
export function evaluate(comp, read, course, event) {
  const zero = event?.zeroTime ?? 0;
  const score = isScoreMode(event);
  const r = {
    status: 'RUN',
    time: null,
    start: null,
    finish: null,
    splits: [],
    finishLeg: null,
    missing: [],
    extra: [],
    warnings: [],
    readId: read?.id ?? null,
    validated: null,
    totalControls: isFg2Course(course)
      ? fg2Sequence(course).length + (fg2Variant(course, comp.circuit)?.controls.length ?? course.variants?.[0]?.length ?? 0)
      : course?.controls?.length
        ? new Set(course.controls).size
        : 0,
    first: null,
    fg2: null,
    score: null,
    note: null,
  };
  const card = read ? cardTimes(read, zero) : null;

  // Départ : saisie manuelle > selon le mode de l'épreuve (puce ou liste de départ)
  const listStart = comp.startTime ?? null;
  const cardStart = card?.start ?? null;
  let start;
  if (comp.manualStart != null) start = comp.manualStart;
  else if (event?.startMode === 'list') start = listStart ?? cardStart;
  else start = cardStart ?? listStart;
  r.start = start;

  // Passage de minuit éventuel
  const unwrap = (t) => (t != null && start != null && t < start - HALF_DAY ? t + DAY : t);
  const finish = comp.manualFinish ?? unwrap(card?.finish ?? null);
  r.finish = finish;

  if (card && course) {
    const punches = card.punches.map((p) => ({ code: p.code, time: unwrap(p.time) }));
    let prev = start;
    const fg2 = score && isFg2Course(course);
    if (fg2) {
      const seq = fg2Sequence(course);
      const assigned = fg2Variant(course, comp.circuit);
      let v = assigned;
      let m = null;
      if (v) m = matchFg2(punches, seq, v.controls, course.loop?.length);
      else {
        // Circuit non attribué (ou inconnu) : on retient celui qui correspond le mieux aux poinçons.
        (course.variants || []).forEach((controls, i) => {
          const t = matchFg2(punches, seq, controls.map(Number), course.loop?.length);
          if (!m || t.faults < m.faults) {
            m = t;
            v = { n: i + 1, controls: controls.map(Number) };
          }
        });
        if (!m) {
          v = { n: null, controls: [] };
          m = matchFg2(punches, seq, [], course.loop?.length);
        }
        r.warnings.push(
          comp.circuit != null && comp.circuit !== ''
            ? `Circuit « ${comp.circuit} » inconnu${v.n ? ` : circuit ${v.n} déduit des poinçons` : ''}`
            : `Circuit non attribué${v.n ? ` : circuit ${v.n} déduit des poinçons` : ''}`
        );
      }
      m.valid.forEach((p, i) => {
        r.splits.push({
          n: i + 1,
          code: p.code,
          time: p.time,
          cumul: p.time != null && start != null ? p.time - start : null,
          leg: p.time != null && prev != null ? p.time - prev : null,
        });
        if (p.time != null && (prev == null || p.time >= prev)) prev = p.time;
      });
      r.missing = [...m.loopMissing.map((x) => x.code), ...m.circuitMissing];
      r.extra = m.extra;
      r.totalControls = seq.length + v.controls.length;
      r.validated = r.totalControls - m.faults;
      r.fg2 = {
        circuit: v.n,
        assigned: !!assigned,
        controls: v.controls,
        sequence: seq,
        laps: Math.max(1, Number(course.laps) || 1),
        faults: m.faults,
        loopMissing: m.loopMissing,
        circuitMissing: m.circuitMissing,
        early: m.early,
      };
    } else if (score) {
      const m = matchScore(punches, course.controls || []);
      m.valid.forEach((p, i) => {
        r.splits.push({
          n: i + 1,
          code: p.code,
          time: p.time,
          cumul: p.time != null && start != null ? p.time - start : null,
          leg: p.time != null && prev != null ? p.time - prev : null,
        });
        // Une heure qui recule (horloge de boîtier mal réglée) ne sert pas de référence au partiel suivant.
        if (p.time != null && (prev == null || p.time >= prev)) prev = p.time;
      });
      r.missing = m.missing;
      r.extra = m.extra;
      r.validated = m.valid.length;
    } else {
      const m = matchCourse(punches, course.controls || []);
      m.found.forEach((j, i) => {
        const code = course.controls[i];
        if (j >= 0) {
          const t = punches[j].time;
          r.splits.push({
            n: i + 1,
            code,
            time: t,
            cumul: t != null && start != null ? t - start : null,
            leg: t != null && prev != null ? t - prev : null,
          });
          if (t != null && (prev == null || t >= prev)) prev = t;
        } else {
          r.splits.push({ n: i + 1, code, time: null, cumul: null, leg: null, missing: true });
          prev = null;
        }
      });
      r.missing = m.missing;
      r.extra = punches.filter((_, i) => !m.used[i]);
      r.validated = r.splits.filter((s) => !s.missing).length;
    }
    if (finish != null && prev != null) r.finishLeg = finish - prev;
  } else if (card) {
    r.extra = card.punches;
  }

  // 1re balise imposée (course au score FG1)
  if (score && card && !r.fg2 && !isFg2Course(course)) {
    const expected = comp.firstControl != null && comp.firstControl !== '' ? Number(comp.firstControl) : null;
    const punched = r.splits[0]?.code ?? null;
    r.first = { expected, punched, ok: expected == null ? null : punched === expected };
  }

  if (start != null && finish != null && finish >= start) r.time = finish - start;

  if (comp.status === 'DNS' || comp.status === 'DNF' || comp.status === 'DSQ') {
    r.status = comp.status;
  } else if (!read && comp.manualFinish == null) {
    r.status = 'RUN';
  } else if (!course) {
    r.status = 'MP';
    r.warnings.push('Aucun circuit associé à la catégorie');
  } else if (start == null) {
    r.status = 'MP';
    r.warnings.push(card ? 'Heure de départ inconnue : boîtier Départ non poinçonné' : 'Heure de départ inconnue');
  } else if (!score && r.missing.length) {
    r.status = 'MP';
  } else if (finish == null) {
    r.status = 'DNF';
  } else if (finish < start) {
    r.status = 'MP';
    r.warnings.push(`Heure d'arrivée (${fmtClock(finish)}) antérieure au départ (${fmtClock(start)}) : boîtiers Départ et Arrivée pas à la même heure`);
  } else {
    r.status = 'OK';
  }

  if (score && r.status === 'OK') {
    r.score = r.fg2
      ? computeNote({ time: r.time, missing: r.fg2.faults, missingLabel: (n) => `${n} balise${n > 1 ? 's' : ''} fautive${n > 1 ? 's' : ''}` }, scoringOf(event))
      : computeNote({ time: r.time, missing: r.missing.length, firstOk: r.first?.ok ?? null }, scoringOf(event));
    r.note = r.score?.note ?? null;
  }
  if (comp.manualStart != null || comp.manualFinish != null) r.warnings.push('Heure corrigée manuellement');
  return r;
}

function rankRows(comps, results, { score = false } = {}) {
  const rows = comps.map((comp) => ({ comp, res: results.get(comp.id), place: null, behind: null }));
  const key = (row) => (row.res.status === 'OK' ? (row.comp.nc ? 1 : 0) : STATUS_ORDER[row.res.status] ?? 9);
  rows.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka !== kb) return ka - kb;
    if (ka <= 1) {
      if (score && a.res.note !== b.res.note) return (b.res.note ?? -1) - (a.res.note ?? -1);
      if (a.res.time !== b.res.time) return a.res.time - b.res.time;
    }
    return compareText(a.comp.lastName, b.comp.lastName) || compareText(a.comp.firstName, b.comp.firstName);
  });
  let place = 0;
  let count = 0;
  let last = null;
  let leader = null;
  for (const row of rows) {
    if (row.res.status === 'OK' && !row.comp.nc) {
      count++;
      const k = score ? `${row.res.note}|${row.res.time}` : row.res.time;
      if (k !== last) place = count;
      last = k;
      row.place = place;
      if (leader == null) leader = row.res.time;
      row.behind = row.res.time - leader;
    }
  }

  if (score) return { rows, ranked: count, bestLegs: [], bestFinishLeg: null };

  // Classements par tronçon et au cumul (coureurs classés uniquement)
  const ranked = rows.filter((r) => r.res.status === 'OK');
  const nControls = rows.reduce((m, r) => Math.max(m, r.res.splits.length), 0);
  const best = [];
  const rankBy = (getter, setter) => {
    const vals = ranked.map((r) => ({ r, v: getter(r) })).filter((x) => x.v != null && x.v >= 0);
    vals.sort((a, b) => a.v - b.v);
    let p = 0;
    let lastV = null;
    vals.forEach((x, i) => {
      if (x.v !== lastV) p = i + 1;
      lastV = x.v;
      setter(x.r, p);
    });
    return vals.length ? vals[0].v : null;
  };
  for (let i = 0; i < nControls; i++) {
    best[i] = rankBy(
      (r) => r.res.splits[i]?.leg,
      (r, p) => (r.res.splits[i].legRank = p)
    );
    rankBy(
      (r) => r.res.splits[i]?.cumul,
      (r, p) => (r.res.splits[i].cumulRank = p)
    );
  }
  const bestFinish = rankBy(
    (r) => r.res.finishLeg,
    (r, p) => (r.res.finishLegRank = p)
  );
  return { rows, ranked: count, bestLegs: best, bestFinishLeg: bestFinish };
}

/** Section d'un coureur (course au score) : texte libre, « Sans section » si vide. */
export function sectionKey(comp) {
  return String(comp?.section ?? '').trim();
}

export function sectionLabel(key) {
  if (!key) return 'Sans section';
  return /^\d+$/.test(key) ? `Section ${key}` : key;
}

/** Calcule tous les résultats d'une épreuve à partir de l'état du magasin. */
export function computeAll(s) {
  const event = s.event;
  const score = isScoreMode(event);
  const readsByComp = new Map();
  const unassigned = [];
  for (const rd of s.cards.values()) {
    if (rd.competitorId && s.competitors.has(rd.competitorId)) {
      const prev = readsByComp.get(rd.competitorId);
      if (!prev || rd.readAt > prev.readAt) readsByComp.set(rd.competitorId, rd);
    } else if (!rd.archived) {
      unassigned.push(rd);
    }
  }
  unassigned.sort((a, b) => b.readAt - a.readAt);

  const results = new Map();
  for (const c of s.competitors.values()) {
    const cls = s.classes.get(c.classId);
    const course = cls ? s.courses.get(cls.courseId) : null;
    const res = evaluate(c, readsByComp.get(c.id), course, event);
    if (!cls) res.warnings.push('Aucune catégorie');
    results.set(c.id, res);
  }

  const byClass = new Map();
  for (const cls of s.classes.values()) byClass.set(cls.id, []);
  const noClass = [];
  for (const c of s.competitors.values()) (byClass.get(c.classId) || noClass).push(c);

  const classes = new Map();
  for (const [classId, comps] of byClass) classes.set(classId, rankRows(comps, results, { score }));

  // Groupes de résultats : catégories (classique) ou sections (score)
  const groups = [];
  if (score) {
    const bySection = new Map();
    for (const c of s.competitors.values()) {
      const k = sectionKey(c);
      if (!bySection.has(k)) bySection.set(k, []);
      bySection.get(k).push(c);
    }
    const keys = [...bySection.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : compareText(a, b)));
    for (const k of keys) {
      const ranking = rankRows(bySection.get(k), results, { score });
      groups.push({ id: 'sec:' + k, key: k, name: sectionLabel(k), courseId: null, ...ranking });
    }
  } else {
    const list = [...s.classes.values()].sort((a, b) => compareText(a.name, b.name));
    for (const cls of list) groups.push({ id: cls.id, key: cls.id, name: cls.name, courseId: cls.courseId, ...classes.get(cls.id) });
  }

  const stats = { total: 0, dns: 0, finished: 0, ok: 0, mp: 0, dnf: 0, dsq: 0, running: 0, unassigned: unassigned.length };
  for (const c of s.competitors.values()) {
    const st = results.get(c.id).status;
    stats.total++;
    if (st === 'DNS') stats.dns++;
    else if (st === 'RUN') stats.running++;
    else {
      stats.finished++;
      if (st === 'OK') stats.ok++;
      else if (st === 'MP') stats.mp++;
      else if (st === 'DNF') stats.dnf++;
      else if (st === 'DSQ') stats.dsq++;
    }
  }

  // Ligne de classement de chaque coureur (dans sa section en mode score, sa catégorie sinon)
  const rowByComp = new Map();
  for (const g of score ? groups : classes.values()) for (const row of g.rows) rowByComp.set(row.comp.id, { ...row, ranked: g.ranked });

  // Classement général (course au score) : meilleure note, puis meilleur temps
  const overall = score ? rankRows([...s.competitors.values()], results, { score }) : null;

  return { results, readsByComp, unassigned, classes, groups, noClass, stats, rowByComp, score, overall };
}

/** Circuits les plus compatibles avec une lecture (pour une puce inconnue). */
export function suggestCourses(read, s) {
  const punches = cardTimes(read, s.event?.zeroTime).punches;
  const score = isScoreMode(s.event);
  const out = [];
  for (const course of s.courses.values()) {
    if (!course.controls?.length) continue;
    const m = score ? matchScore(punches, course.controls) : matchCourse(punches, course.controls);
    const extra = score ? m.extra.length : m.used.filter((u) => !u).length;
    const classes = [...s.classes.values()].filter((c) => c.courseId === course.id);
    out.push({ course, missing: m.missing.length, extra, classes });
  }
  out.sort((a, b) => a.missing - b.missing || a.extra - b.extra);
  return out.slice(0, 3);
}
