// « Noter les absents » : pendant la course, on coche d'un appui les personnels absents ou qui ne prennent
// pas le départ, section par section. Les coches sont gardées en passant d'un onglet à l'autre ; à la
// validation, ils sont notés « absent / non partant » et les compteurs (partis, arrivés, encore sur le
// circuit) se mettent à jour.
import { html, useState } from '../../lib.js';
import { toast } from '../../core/bus.js';
import { getDerived, mutate, putOp, store } from '../../core/store.js';
import { compareText, personName, plural } from '../../core/util.js';
import { sectionKey, sectionLabel } from '../../domain/results.js';
import { Button, Icon, Modal } from '../components.js';

export function AbsentsModal({ onClose }) {
  const d = getDerived();
  const people = [...store.competitors.values()].filter((c) => c.lastName || c.firstName);
  const [marked, setMarked] = useState(() => new Set(people.filter((c) => c.status === 'DNS').map((c) => c.id)));
  const sections = new Map();
  for (const c of people) {
    const k = sectionKey(c);
    if (!sections.has(k)) sections.set(k, []);
    sections.get(k).push(c);
  }
  const keys = [...sections.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : compareText(a, b)));
  for (const k of keys) sections.get(k).sort((a, b) => compareText(a.lastName, b.lastName) || compareText(a.firstName, b.firstName));
  const [tab, setTab] = useState(keys[0] ?? '');
  const list = sections.get(tab) || [];
  const arrived = (c) => d.readsByComp.has(c.id);

  const toggle = (c) => {
    if (arrived(c)) return toast(`${personName(c)} a déjà passé sa puce : il ne peut pas être absent.`, 'info');
    setMarked((m) => {
      const n = new Set(m);
      if (n.has(c.id)) n.delete(c.id);
      else n.add(c.id);
      return n;
    });
  };
  const countIn = (k) => (sections.get(k) || []).filter((c) => marked.has(c.id)).length;

  const validate = () => {
    const ops = [];
    for (const c of people) {
      const isAbsent = marked.has(c.id) && !arrived(c);
      if (isAbsent && c.status !== 'DNS') ops.push(putOp('competitor', { ...c, status: 'DNS' }));
      if (!isAbsent && c.status === 'DNS') ops.push(putOp('competitor', { ...c, status: '' }));
    }
    if (ops.length) mutate(ops);
    const total = people.filter((c) => marked.has(c.id) && !arrived(c)).length;
    const left = people.filter((c) => c.card && !marked.has(c.id) && !arrived(c)).length;
    toast(`${plural(total, 'absent noté', 'absents notés')} · ${plural(left, 'coureur encore sur le circuit', 'coureurs encore sur le circuit')}.`, 'success', { duration: 6000 });
    onClose();
  };

  const total = [...marked].filter((id) => store.competitors.has(id)).length;

  return html`<${Modal}
    title="Noter les absents"
    size="lg"
    onClose=${onClose}
    autoFocus=${false}
    footer=${html`<span class="muted small">${plural(total, 'absent coché', 'absents cochés')} au total</span><span class="spacer"></span>
      <${Button} onClick=${onClose}>Annuler</${Button}>
      <${Button} variant="primary" icon="check" onClick=${validate}>Valider</${Button}>`}
  >
    <p class="muted small">Touchez le nom des personnels absents ou qui ne prennent pas le départ. Les coches sont gardées d'une section à l'autre ; validez une fois toutes les sections faites.</p>
    <div class="xp-tabs" role="tablist">
      ${keys.map(
        (k) => html`<button type="button" role="tab" class=${'xp-tab' + (k === tab ? ' on' : '')} aria-selected=${k === tab} onClick=${() => setTab(k)}>
          ${sectionLabel(k)} ${countIn(k) ? html`<small class="abs-count">${countIn(k)} abs.</small>` : html`<small>${sections.get(k).length}</small>`}
        </button>`
      )}
    </div>
    <div class="abs-list">
      ${list.map((c) => {
        const on = marked.has(c.id);
        const done = arrived(c);
        return html`<button type="button" key=${c.id} class=${'abs-row' + (on ? ' on' : '') + (done ? ' done' : '')} onClick=${() => toggle(c)} aria-pressed=${on}>
          <span class="abs-box">${on ? html`<${Icon} name="check" size=${18} />` : ''}</span>
          <span class="abs-name"><strong>${c.lastName}</strong> ${c.firstName}</span>
          <span class="abs-state">${done ? 'Arrivé' : on ? 'Absent' : c.card ? html`Puce <span class="mono">${c.card}</span>` : ''}</span>
        </button>`;
      })}
    </div>
  <//>`;
}
