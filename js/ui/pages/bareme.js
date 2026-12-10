// Barèmes de notation (course au score) : affichage et modification dans les réglages.
import { html, useState } from '../../lib.js';
import { toast } from '../../core/bus.js';
import { saveBareme } from '../../core/settings.js';
import { DEFAULT_SCORING, scoringOf } from '../../domain/scoring.js';
import { Button, Field, IconButton, Modal } from '../components.js';

/** Résumé lisible d'un barème : `cfg` (barème) ou `event` (barème copié dans la course). */
export function BaremeSummary({ event, cfg: raw }) {
  const cfg = scoringOf(raw ? { scoring: raw } : event);
  const last = cfg.steps[cfg.steps.length - 1];
  const scale = cfg.penaltyScale || [];
  return html`<div class="bareme">
    <div class="bareme-steps">
      ${cfg.steps.map(([m, n]) => html`<div class="bareme-step"><span>${`${cfg.inclusive ? '≤' : '<'} ${m} min`}</span><strong>${n}</strong></div>`)}
    </div>
    <ul class="bareme-rules">
      ${cfg.overtimeMode === 'fixed'
        ? html`<li>Au-delà de ${last?.[0]} min : <strong>${cfg.overtimeNote} pt${Math.abs(cfg.overtimeNote) > 1 ? 's' : ''}</strong></li>`
        : html`<li>Au-delà de ${last?.[0]} min : <strong>−${cfg.overtimePerMinute} pt par minute</strong> ${cfg.overtimeRounding === 'started' ? 'entamée' : 'écoulée'}</li>`}
      ${cfg.firstPenalty ? html`<li>1re balise imposée non respectée : <strong>−${cfg.firstPenalty} pts</strong></li>` : ''}
      ${scale.length
        ? html`<li>Balises fautives (manquantes ou mauvais numéro) : ${scale.map(
            (p, i) => html`${i ? ' · ' : ''}<strong>${i + 1}${i === scale.length - 1 && i > 0 ? ' et plus' : ''} → −${p}</strong>`
          )}</li>`
        : html`<li>Par balise manquante : <strong>−${cfg.missingPenalty} pts</strong></li>`}
      <li>Note finale comprise entre ${cfg.minNote} et ${cfg.maxNote}</li>
    </ul>
  </div>`;
}

const num = (v) => {
  const n = Number(String(v).replace(',', '.').trim());
  return String(v).trim() !== '' && Number.isFinite(n) ? n : null;
};

/** Création / modification d'un barème de la bibliothèque (Réglages). */
export function BaremeEditorModal({ bareme, onClose, onSaved }) {
  const initial = bareme || { name: '', ...JSON.parse(JSON.stringify(DEFAULT_SCORING)) };
  const [name, setName] = useState(initial.name || '');
  const [steps, setSteps] = useState(initial.steps.map(([m, n]) => [String(m), String(n)]));
  const [cfg, setCfg] = useState({
    inclusive: initial.inclusive ? 'yes' : 'no',
    overtimeMode: initial.overtimeMode === 'fixed' ? 'fixed' : 'perMinute',
    overtimeNote: String(initial.overtimeNote ?? 0),
    penaltyMode: initial.penaltyScale?.length ? 'scale' : 'each',
    penaltyScale: (initial.penaltyScale || []).join(' ; '),
    overtimePerMinute: String(initial.overtimePerMinute ?? 1),
    overtimeRounding: initial.overtimeRounding || 'started',
    firstPenalty: String(initial.firstPenalty ?? 0),
    missingPenalty: String(initial.missingPenalty ?? 0),
    minNote: String(initial.minNote ?? 0),
    maxNote: String(initial.maxNote ?? 20),
  });
  const set = (k) => (e) => setCfg({ ...cfg, [k]: e.target.value });
  const setStep = (i, j) => (e) => setSteps(steps.map((s, k) => (k === i ? (j === 0 ? [e.target.value, s[1]] : [s[0], e.target.value]) : s)));

  // Contrôle des valeurs : on ne peut pas enregistrer un barème incohérent.
  const errors = [];
  if (!name.trim()) errors.push('Donnez un nom au barème.');
  const parsed = steps.map(([m, n]) => [num(m), num(n)]);
  if (!parsed.length) errors.push('Ajoutez au moins un seuil de temps.');
  parsed.forEach(([m, n], i) => {
    if (m == null || m <= 0) errors.push(`Seuil ${i + 1} : durée en minutes invalide.`);
    if (n == null) errors.push(`Seuil ${i + 1} : note invalide.`);
  });
  const mins = parsed.map(([m]) => m).filter((m) => m != null);
  if (new Set(mins).size !== mins.length) errors.push('Deux seuils ont la même durée.');
  for (const k of ['overtimePerMinute', 'firstPenalty', 'missingPenalty', 'minNote', 'maxNote']) {
    if (num(cfg[k]) == null) errors.push('Les pénalités et les notes minimale / maximale doivent être des nombres.');
  }
  if (num(cfg.minNote) != null && num(cfg.maxNote) != null && num(cfg.minNote) > num(cfg.maxNote)) errors.push('La note minimale dépasse la note maximale.');
  if (cfg.overtimeMode === 'fixed' && num(cfg.overtimeNote) == null) errors.push('Note au-delà du dernier seuil invalide.');
  const scaleParts = cfg.penaltyScale.split(/[;\s]+/).filter(Boolean);
  const scale = scaleParts.map(num);
  if (cfg.penaltyMode === 'scale' && (!scale.length || scale.some((x) => x == null || x < 0))) errors.push('Échelle de pénalités : des nombres séparés par « ; » (ex. : 3 ; 6 ; 15 ; 20).');
  const uniqueErrors = [...new Set(errors)];

  const save = async () => {
    if (uniqueErrors.length) return;
    try {
      const doc = await saveBareme({
        ...(bareme || {}),
        name: name.trim(),
        steps: parsed.sort((a, b) => a[0] - b[0]),
        inclusive: cfg.inclusive === 'yes',
        overtimeMode: cfg.overtimeMode,
        overtimeNote: cfg.overtimeMode === 'fixed' ? num(cfg.overtimeNote) : 0,
        penaltyScale: cfg.penaltyMode === 'scale' ? scale : [],
        overtimePerMinute: num(cfg.overtimePerMinute),
        overtimeRounding: cfg.overtimeRounding,
        firstPenalty: num(cfg.firstPenalty),
        missingPenalty: num(cfg.missingPenalty),
        minNote: num(cfg.minNote),
        maxNote: num(cfg.maxNote),
      });
      toast(`Barème « ${doc.name} » enregistré.`, 'success');
      onSaved?.(doc);
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  return html`<${Modal}
    title=${bareme?.id ? `Barème « ${bareme.name} »` : 'Nouveau barème'}
    size="lg"
    onClose=${onClose}
    onSubmit=${save}
    footer=${html`<span class="text-err small">${uniqueErrors[0] || ''}</span><span class="spacer"></span>
      <${Button} onClick=${onClose}>Annuler</${Button}><${Button} type="submit" variant="primary" disabled=${uniqueErrors.length > 0}>Enregistrer</${Button}>`}
  >
    <${Field} label="Nom du barème"><input class="input" value=${name} onInput=${(e) => setName(e.target.value)} placeholder="Ex. : Barème CM1, Barème FG…" /><//>
    <div class="field-label mt">Note selon le temps de course (si toutes les balises sont validées)</div>
    <div class="bareme-edit">
      ${steps.map(
        ([m, n], i) => html`<div class="bareme-edit-row" key=${i}>
          <span>${cfg.inclusive === 'yes' ? '≤' : '<'}</span><input class=${'input input-sm mono' + (parsed[i][0] == null || parsed[i][0] <= 0 ? ' invalid' : '')} value=${m} onInput=${setStep(i, 0)} inputmode="numeric" /><span>min →</span>
          <input class=${'input input-sm mono' + (parsed[i][1] == null ? ' invalid' : '')} value=${n} onInput=${setStep(i, 1)} inputmode="numeric" /><span>pts</span>
          <${IconButton} icon="x" title="Retirer ce seuil" onClick=${() => setSteps(steps.filter((_, k) => k !== i))} />
        </div>`
      )}
    </div>
    <${Button} small icon="plus" class="mt" onClick=${() => {
      const lastMin = num(steps[steps.length - 1]?.[0]) || 0;
      const lastNote = num(steps[steps.length - 1]?.[1]);
      setSteps([...steps, [String(lastMin + 3), String(lastNote != null ? lastNote - 1 : 10)]]);
    }}>Ajouter un seuil</${Button}>
    <div class="form-grid mt">
      <${Field} label="Seuils de temps">
        <select class="input" value=${cfg.inclusive} onChange=${set('inclusive')}>
          <option value="no">« Moins de » (30:00 passe au seuil suivant)</option>
          <option value="yes">« Jusqu'à » inclus (27:00 garde la note, 27:01 non)</option>
        </select>
      <//>
      <${Field} label="Au-delà du dernier seuil">
        <select class="input" value=${cfg.overtimeMode} onChange=${set('overtimeMode')}>
          <option value="perMinute">Des points perdus par minute</option>
          <option value="fixed">Une note de temps fixe</option>
        </select>
      <//>
      ${cfg.overtimeMode === 'fixed'
        ? html`<${Field} label="Note de temps au-delà du dernier seuil"><input class="input" value=${cfg.overtimeNote} onInput=${set('overtimeNote')} inputmode="numeric" /><//>`
        : html`<${Field} label="Points perdus par minute de dépassement"><input class="input" value=${cfg.overtimePerMinute} onInput=${set('overtimePerMinute')} inputmode="numeric" /><//>
            <${Field} label="Décompte des minutes de dépassement">
              <select class="input" value=${cfg.overtimeRounding} onChange=${set('overtimeRounding')}>
                <option value="started">Minute entamée (comme SportSoftware)</option>
                <option value="full">Minute écoulée (complète)</option>
              </select>
            <//>`}
      <${Field} label="Pénalité : 1re balise imposée non respectée"><input class="input" value=${cfg.firstPenalty} onInput=${set('firstPenalty')} inputmode="numeric" /><//>
      <${Field} label="Pénalité des balises manquantes">
        <select class="input" value=${cfg.penaltyMode} onChange=${set('penaltyMode')}>
          <option value="each">Par balise manquante</option>
          <option value="scale">Selon le nombre de balises fautives (échelle)</option>
        </select>
      <//>
      ${cfg.penaltyMode === 'scale'
        ? html`<${Field} label="Échelle : 1 ; 2 ; 3 ; 4 et plus balises fautives" hint="Ex. : 3 ; 6 ; 15 ; 20"><input class="input mono" value=${cfg.penaltyScale} onInput=${set('penaltyScale')} /><//>`
        : html`<${Field} label="Pénalité par balise manquante"><input class="input" value=${cfg.missingPenalty} onInput=${set('missingPenalty')} inputmode="numeric" /><//>`}
      <${Field} label="Note minimale"><input class="input" value=${cfg.minNote} onInput=${set('minNote')} inputmode="numeric" /><//>
      <${Field} label="Note maximale"><input class="input" value=${cfg.maxNote} onInput=${set('maxNote')} inputmode="numeric" /><//>
    </div>
  <//>`;
}
