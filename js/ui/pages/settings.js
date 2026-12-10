// Menus « Circuits » et « Barèmes » de l'accueil : circuits et barèmes communs à toutes les courses.
import { html, useState } from '../../lib.js';
import { confirmDialog, toast } from '../../core/bus.js';
import { addBalises, circuitControls, deleteBareme, deleteCircuit, fg2Circuit, saveCircuit } from '../../core/settings.js';
import { Button, EmptyState, Field, Icon, IconButton, Modal, Spinner } from '../components.js';
import { useSettings } from '../hooks.js';
import { ControlChips, Fg2Plan, circuitSummary, parseControls } from './courses.js';
import { ControlPicker } from './control-picker.js';
import { BaremeEditorModal, BaremeSummary } from './bareme.js';

/** Création / modification d'un circuit de la bibliothèque (FG1 : balises au choix · FG2 : boucle + circuits attribués). */
export function CircuitEditorModal({ circuit, onClose, onSaved }) {
  const [name, setName] = useState(circuit?.name || '');
  const [kind, setKind] = useState(circuit?.kind === 'fg2' ? 'fg2' : 'fg1');
  const [codes, setCodes] = useState([...(circuit?.kind === 'fg2' ? [] : circuit?.controls || [])]);
  const model = circuit?.kind === 'fg2' ? circuit : fg2Circuit();
  const [loopText, setLoopText] = useState((model.loop || []).join('-'));
  const [laps, setLaps] = useState(String(model.laps || 2));
  const [variantTexts, setVariantTexts] = useState((model.variants || []).map((v) => v.join('-')));

  const loop = parseControls(loopText);
  const variants = variantTexts.map((t) => parseControls(t));
  const lapsN = Number(laps);
  let error = !name.trim() ? 'Donnez un nom au circuit.' : '';
  if (!error && kind === 'fg1' && !codes.length) error = 'Sélectionnez au moins une balise.';
  if (!error && kind === 'fg2') {
    if (loop.bad.length || !loop.codes.length) error = 'Boucle : numéros de balises invalides.';
    else if (!Number.isInteger(lapsN) || lapsN < 1 || lapsN > 9) error = 'Nombre de boucles : de 1 à 9.';
    else if (!variants.length) error = 'Ajoutez au moins un circuit attribué.';
    else {
      const i = variants.findIndex((v) => v.bad.length || !v.codes.length);
      if (i >= 0) error = `Circuit ${i + 1} : numéros de balises invalides.`;
      const j = variants.findIndex((v) => v.codes.some((c) => loop.codes.includes(c)));
      if (!error && j >= 0) error = `Circuit ${j + 1} : une balise de la boucle ne peut pas faire partie d'un circuit.`;
    }
  }
  const save = async () => {
    if (error) return;
    try {
      const base = { ...(circuit || {}), name: name.trim() };
      let doc;
      if (kind === 'fg2') {
        const c = { ...base, kind: 'fg2', loop: loop.codes, laps: lapsN, variants: variants.map((v) => v.codes) };
        doc = await saveCircuit({ ...c, controls: circuitControls(c) });
        await addBalises(doc.controls).catch(() => {});
      } else {
        const { kind: _k, loop: _l, laps: _n, variants: _v, ...rest } = base;
        doc = await saveCircuit({ ...rest, controls: codes });
      }
      toast(`Circuit « ${doc.name} » enregistré.`, 'success');
      onSaved?.(doc);
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  return html`<${Modal}
    title=${circuit?.id ? `Circuit « ${circuit.name} »` : 'Nouveau circuit'}
    size="lg"
    onClose=${onClose}
    onSubmit=${save}
    footer=${html`<span class="text-err small">${error}</span><span class="spacer"></span>
      <${Button} onClick=${onClose}>Annuler</${Button}><${Button} type="submit" variant="primary" disabled=${!!error}>Enregistrer</${Button}>`}
  >
    <div class="form-grid">
      <${Field} label="Nom du circuit"><input class="input" value=${name} onInput=${(e) => setName(e.target.value)} placeholder=${kind === 'fg2' ? 'Ex. : CO FG2' : 'Ex. : CO FG1 — 20 balises'} /><//>
      <${Field} label="Type de course">
        <select class="input" value=${kind} onChange=${(e) => setKind(e.target.value)}>
          <option value="fg1">FG1 — balises au choix, 1re balise imposée (barème CM1)</option>
          <option value="fg2">FG2 — boucles imposées puis circuit attribué (barème FG2)</option>
        </select>
      <//>
    </div>
    ${kind === 'fg1'
      ? html`<div class="field-label">Balises du circuit · touchez une balise pour l'ajouter ou la retirer</div>
          <${ControlPicker} value=${codes} onChange=${setCodes} />`
      : html`<div class="form-grid">
            <${Field} label="Boucle imposée (dans l'ordre)" hint="Ex. : 110-117-101">
              <input class=${'input mono' + (loop.bad.length ? ' invalid' : '')} value=${loopText} onInput=${(e) => setLoopText(e.target.value)} />
            <//>
            <${Field} label="Nombre de boucles"><input class="input" value=${laps} inputmode="numeric" onInput=${(e) => setLaps(e.target.value)} /><//>
          </div>
          <div class="field-label mt">Circuits attribués (balises dans n'importe quel ordre, après les boucles)</div>
          <div class="bareme-edit">
            ${variantTexts.map(
              (t, i) => html`<div class="bareme-edit-row fg2-edit-row" key=${i}>
                <span>Circuit ${i + 1}</span>
                <input class=${'input input-sm mono' + (variants[i].bad.length || !variants[i].codes.length ? ' invalid' : '')} value=${t}
                  onInput=${(e) => setVariantTexts(variantTexts.map((x, k) => (k === i ? e.target.value : x)))} placeholder="34-43-45" />
                <${IconButton} icon="x" title="Retirer ce circuit" onClick=${() => setVariantTexts(variantTexts.filter((_, k) => k !== i))} />
              </div>`
            )}
          </div>
          <${Button} small icon="plus" class="mt" onClick=${() => setVariantTexts([...variantTexts, ''])}>Ajouter un circuit</${Button}>
          ${!error && html`<div class="wz-box mt"><${Fg2Plan} circuit=${{ loop: loop.codes, laps: lapsN, variants: variants.map((v) => v.codes) }} /></div>`}`}
  <//>`;
}

function CircuitsTab() {
  const st = useSettings();
  const [editing, setEditing] = useState(null);
  const del = async (c) => {
    const ok = await confirmDialog({
      title: 'Supprimer le circuit',
      message: `Supprimer « ${c.name} » de la liste ? Les courses qui l'utilisent déjà gardent leurs balises.`,
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (ok) deleteCircuit(c.id).catch((e) => toast(e.message, 'error'));
  };
  return html`
    <div class="settings-head">
      <${Button} icon="plus" variant="primary" onClick=${() => setEditing('new')}>Nouveau circuit</${Button}>
    </div>
    ${st.circuits.length
      ? html`<div class="library">
          ${st.circuits.map(
            (c) => html`<div class="library-item" key=${c.id}>
              <div class="library-info">
                <strong>${c.name} · ${circuitSummary(c)}</strong>
                ${c.kind === 'fg2' ? html`<${Fg2Plan} circuit=${c} />` : html`<${ControlChips} controls=${c.controls} max=${24} />`}
              </div>
              <div class="row-actions tight">
                <${IconButton} icon="edit" title="Modifier" onClick=${() => setEditing(c)} />
                <${IconButton} icon="trash" title="Supprimer" onClick=${() => del(c)} />
              </div>
            </div>`
          )}
        </div>`
      : html`<div class="card"><${EmptyState} icon="route" title="Aucun circuit" >
          <${Button} icon="plus" variant="primary" onClick=${() => setEditing('new')}>Nouveau circuit</${Button}>
        <//></div>`}
    ${editing && html`<${CircuitEditorModal} circuit=${editing === 'new' ? null : editing} onClose=${() => setEditing(null)} />`}
  `;
}

function BaremesTab() {
  const st = useSettings();
  const [editing, setEditing] = useState(null);
  const del = async (b) => {
    if (st.baremes.length <= 1) return toast('Il faut garder au moins un barème.', 'warning');
    const ok = await confirmDialog({
      title: 'Supprimer le barème',
      message: `Supprimer « ${b.name} » ? Les courses qui l'utilisent déjà gardent leur barème.`,
      confirmLabel: 'Supprimer',
      danger: true,
    });
    if (ok) deleteBareme(b.id).catch((e) => toast(e.message, 'error'));
  };
  const duplicate = (b) => {
    const { id, ...rest } = b;
    setEditing({ ...JSON.parse(JSON.stringify(rest)), name: `${b.name} (copie)` });
  };
  return html`
    <div class="settings-head">
      <${Button} icon="plus" variant="primary" onClick=${() => setEditing('new')}>Nouveau barème</${Button}>
    </div>
    <div class="bareme-list">
      ${st.baremes.map(
        (b) => html`<section class="card bareme-card" key=${b.id}>
          <header class="card-head">
            <h2>${b.name}</h2>
            <div class="card-actions">
              <${Button} small icon="list" onClick=${() => duplicate(b)}>Dupliquer</${Button}>
              <${IconButton} icon="edit" title="Modifier" onClick=${() => setEditing(b)} />
              <${IconButton} icon="trash" title="Supprimer" onClick=${() => del(b)} />
            </div>
          </header>
          <div class="card-body"><${BaremeSummary} cfg=${b} /></div>
        </section>`
      )}
    </div>
    ${editing && html`<${BaremeEditorModal} bareme=${editing === 'new' ? null : editing} onClose=${() => setEditing(null)} />`}
  `;
}

/** Page « Circuits » ou « Barèmes » (ouverte depuis l'accueil). */
export function SettingsPage({ tab = 'circuits' }) {
  const st = useSettings();
  const current = tab === 'baremes' ? 'baremes' : 'circuits';
  const head =
    current === 'circuits'
      ? { title: 'Circuits', sub: "Les circuits proposés à chaque nouvelle course. Les balises se choisissent d'un clic." }
      : { title: 'Barèmes', sub: 'Les barèmes de notation proposés à chaque nouvelle course.' };
  return html`
    <header class="page-head">
      <div>
        <h1>${head.title}</h1>
        <p class="page-sub">${head.sub}</p>
      </div>
      ${!location.hash.startsWith('#/e/') && html`<div class="page-actions"><${Button} icon="arrowLeft" onClick=${() => (location.hash = '#/')}>Accueil</${Button}></div>`}
    </header>
    ${st.error && html`<div class="banner banner-error"><${Icon} name="alert" /> ${st.error}</div>`}
    ${!st.loaded && !st.error
      ? html`<${Spinner} label="Chargement…" />`
      : st.loaded && (current === 'circuits' ? html`<${CircuitsTab} />` : html`<${BaremesTab} />`)}
  `;
}
