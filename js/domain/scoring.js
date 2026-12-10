// Notation /20 des courses au score militaires.
//
// Barème « CM1 Course d'Orientation Militaire » (FG1, par défaut) :
//  - Note de temps : 20 en moins de 30 min, puis -1 point toutes les 3 min (10 en moins de 60 min).
//  - Au-delà du dernier seuil (1 h) : -1 point par minute entamée (comme SportSoftware : 1 h 00 min 35 → -1).
//  - 1re balise imposée non respectée : -3 points.
//  - Chaque balise manquante : -5 points.
//
// Barème FG2 :
//  - Note de temps : 20 jusqu'à 27 min incluses (27:00 = 20, 27:01 = 19), puis -1 point par tranche de 2 min,
//    1 point jusqu'à 65 min, 0 au-delà.
//  - Pénalité selon le nombre de balises fautives (manquantes ou mauvais numéro) : 1 → -3, 2 → -6, 3 → -15,
//    4 et plus → -20.
//  Toutes les pénalités s'appliquent sur la note finale, bornée entre minNote et maxNote.

export const DEFAULT_SCORING = {
  steps: [
    [30, 20],
    [33, 19],
    [36, 18],
    [39, 17],
    [42, 16],
    [45, 15],
    [48, 14],
    [51, 13],
    [54, 12],
    [57, 11],
    [60, 10],
  ],
  inclusive: false, // false : « moins de N min » · true : « jusqu'à N min incluses »
  overtimeMode: 'perMinute', // au-delà du dernier seuil : 'perMinute' (points perdus par minute) · 'fixed' (note fixe)
  overtimePerMinute: 1,
  overtimeRounding: 'started', // 'started' : par minute entamée · 'full' : par minute écoulée
  overtimeNote: 0, // note de temps au-delà du dernier seuil (overtimeMode 'fixed')
  firstPenalty: 3,
  missingPenalty: 5,
  penaltyScale: [], // vide : missingPenalty par balise · sinon pénalité totale selon le nombre de balises fautives (1, 2, 3…, la dernière vaut pour « et plus »)
  minNote: 0,
  maxNote: 20,
};

/** Barème FG2 (circuit FG2 : 2 boucles imposées puis 3 balises du circuit attribué). */
export const FG2_SCORING = {
  steps: Array.from({ length: 20 }, (_, i) => [27 + 2 * i, 20 - i]), // ≤ 27 → 20 … ≤ 65 → 1
  inclusive: true,
  overtimeMode: 'fixed',
  overtimePerMinute: 0,
  overtimeRounding: 'started',
  overtimeNote: 0,
  firstPenalty: 0,
  missingPenalty: 3,
  penaltyScale: [3, 6, 15, 20],
  minNote: 0,
  maxNote: 20,
};

export function scoringOf(event) {
  const cfg = { ...DEFAULT_SCORING, ...(event?.scoring || {}) };
  cfg.steps = [...(cfg.steps?.length ? cfg.steps : DEFAULT_SCORING.steps)]
    .map(([m, n]) => [Number(m), Number(n)])
    .filter(([m, n]) => Number.isFinite(m) && Number.isFinite(n))
    .sort((a, b) => a[0] - b[0]);
  cfg.penaltyScale = (Array.isArray(cfg.penaltyScale) ? cfg.penaltyScale : []).map(Number).filter((n) => Number.isFinite(n));
  return cfg;
}

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

/** Pénalité totale pour n balises fautives d'après l'échelle (la dernière valeur vaut pour « et plus »). */
export function scalePenalty(scale, n) {
  if (!n || !scale?.length) return 0;
  return scale[Math.min(n, scale.length) - 1];
}

/**
 * time : durée de course en secondes · missing : nombre de balises manquantes (ou fautives en FG2)
 * firstOk : true / false / null (pas de 1re balise imposée)
 * missingLabel : (n) => libellé de la pénalité (par défaut « n balises manquantes »)
 * Renvoie { base, penalties: [{label, points}], raw, note } ou null si le temps est inconnu.
 */
export function computeNote({ time, missing = 0, firstOk = null, missingLabel = null }, cfg = DEFAULT_SCORING) {
  if (time == null || !Number.isFinite(time) || time < 0) return null;
  const steps = cfg.steps;
  const penalties = [];
  let base;
  const step = steps.find(([limit]) => (cfg.inclusive ? time <= limit * 60 : time < limit * 60));
  if (step) {
    base = step[1];
  } else if (cfg.overtimeMode === 'fixed') {
    base = Number(cfg.overtimeNote) || 0;
  } else {
    const [limit, note] = steps[steps.length - 1];
    const over = time - limit * 60;
    // Minute entamée : 1 h 00 min 00 s → 0 · 1 h 00 min 01 s → 1 · 1 h 01 min 00 s → 1 · 1 h 01 min 38 s → 2
    const minutes = cfg.overtimeRounding === 'started' ? Math.ceil(over / 60) : Math.floor(over / 60);
    base = note;
    if (minutes > 0 && cfg.overtimePerMinute) {
      penalties.push({ label: `Temps au-delà de ${limit} min : ${plural(minutes, 'minute', 'minutes')}`, points: minutes * cfg.overtimePerMinute });
    }
  }
  if (firstOk === false && cfg.firstPenalty) penalties.push({ label: '1re balise imposée non respectée', points: cfg.firstPenalty });
  if (missing > 0) {
    const label = missingLabel ? missingLabel(missing) : plural(missing, 'balise manquante', 'balises manquantes');
    const points = cfg.penaltyScale?.length ? scalePenalty(cfg.penaltyScale, missing) : missing * (cfg.missingPenalty || 0);
    if (points) penalties.push({ label, points });
  }
  const raw = base - penalties.reduce((sum, p) => sum + p.points, 0);
  return { base, penalties, raw, note: Math.max(cfg.minNote, Math.min(cfg.maxNote, raw)) };
}
