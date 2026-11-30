// Programmation des boîtiers SportIdent : fonction, n° de poste, heure, batterie.
import { html, useEffect, useState } from '../../lib.js';
import { confirmDialog, toast } from '../../core/bus.js';
import { station, humanError } from '../../sportident/station.js';
import { CONFIG_MODES, MODE_NAMES, MODE_READOUT, isControlMode } from '../../sportident/constants.js';
import { Badge, Button, Card, Field, Icon, PageHeader, Segmented, EmptyState } from '../components.js';
import { useSettings, useStation } from '../hooks.js';
import { addBalises, noteBaliseChecked, noteStationChecked, refineBalisePosition, removeBalise, setBalisePosition, stationInfo } from '../../core/settings.js';
import { parseCodeList } from './control-picker.js';
import { StationPanel } from './readout.js';
import { ChipsPanel } from './chips.js';
import { PlanTab } from './map.js';
import { currentFix, gps, gpsWasEnabled, onGps, startGps } from '../../map/gps.js';

const distanceM = (a, b) => {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371000;
};

const fmtWhen = (at) => {
  if (!at) return '';
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return `${today ? "aujourd'hui" : 'le ' + d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR').slice(0, 5)}`;
};
const fmtAgo = (at) => {
  const days = Math.floor((Date.now() - at) / 86400000);
  return days < 1 ? '' : days === 1 ? ' (hier)' : ` (il y a ${days} jours)`;
};

function driftOf(info) {
  if (!info?.clock || !info.clockReadAt) return null;
  return Math.round((info.clock.getTime() - new Date(info.clockReadAt).getTime()) / 1000);
}

function fmtDrift(s) {
  if (s == null) return '—';
  const a = Math.abs(s);
  if (a <= 2) return "à l'heure";
  const m = Math.floor(a / 60);
  const txt = m ? `${m} min ${String(a % 60).padStart(2, '0')} s` : `${a} s`;
  return `${s > 0 ? 'avance' : 'retard'} de ${txt}`;
}

function modeLabel(mode) {
  return CONFIG_MODES.find((m) => m.value === mode)?.label || MODE_NAMES[mode] || `mode ${mode}`;
}

const settingLabel = (mode, code) => `${modeLabel(mode)} n° ${code}`;

/** Heure du boîtier, qui avance en direct (d'après l'écart mesuré à la lecture). */
function LiveClock({ info }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const drift = driftOf(info);
  if (drift == null) return html`<span class="muted">illisible</span>`;
  const now = new Date(Date.now() + drift * 1000);
  return html`<span class="mono clock-big">${now.toLocaleTimeString('fr-FR')}</span>
    <span class=${Math.abs(drift) > 2 ? 'text-warn' : 'text-ok'}> ${fmtDrift(drift)}</span>`;
}

function BatteryGauge({ percent }) {
  if (percent == null) return html`<span class="muted">non disponible</span>`;
  const kind = percent < 20 ? 'err' : percent < 40 ? 'warn' : 'ok';
  return html`<span class="battery">
    <span class=${'battery-bar battery-' + kind}><span style=${`width:${percent}%`}></span></span>
    <strong class=${'text-' + (kind === 'warn' ? 'warn' : kind)}>${percent} %</strong>
  </span>`;
}

function InfoGrid({ info, onSyncClock, busy }) {
  const drift = driftOf(info);
  const late = drift == null || Math.abs(drift) > 2;
  return html`<dl class="facts station-facts">
    <dt>Boîtier</dt><dd><strong>${info.model}</strong> n° ${info.serial} <span class="muted small">· firmware ${info.firmware}</span></dd>
    <dt>Fonction</dt><dd><strong>${modeLabel(info.mode)}</strong> · n° <strong>${info.code}</strong></dd>
    <dt>Batterie</dt>
    <dd>
      <${BatteryGauge} percent=${info.batteryPercent} />
      ${info.capacityMah && html`<span class="muted small"> · ${info.usedMah} mAh consommés sur ${info.capacityMah} mAh</span>`}
      ${info.batteryPercent != null && info.batteryPercent < 20 && html`<br /><span class="text-err small"><b>Pile à changer</b> avant la prochaine course.</span>`}
      ${info.batteryDate && html`<br /><span class="muted small">Pile changée le ${info.batteryDate}</span>`}
    </dd>
    <dt>Contrôle</dt>
    <dd>
      <strong>${fmtWhen(info.checkedNow || Date.now())}</strong>
      <br /><span class="muted small">${info.prev?.checkedAt ? `Contrôle précédent : ${fmtWhen(info.prev.checkedAt)}${fmtAgo(info.prev.checkedAt)}` : 'Premier contrôle enregistré pour ce boîtier'}</span>
    </dd>
    <dt>Heure</dt>
    <dd>
      <${LiveClock} info=${info} />
      <br /><span class="muted small">${info.clockSetNow ? `Mis à l'heure ${fmtWhen(info.clockSetNow)}` : info.prev?.clockSetAt ? `Dernière mise à l'heure : ${fmtWhen(info.prev.clockSetAt)}` : "Jamais mis à l'heure par CO - P3OPS"}</span>
      ${onSyncClock &&
      html`<div class="mt-sm"><${Button} small variant=${late ? 'primary' : 'secondary'} icon="clock" onClick=${onSyncClock} disabled=${busy}>${late ? "Mettre à l'heure" : "Resynchroniser l'heure"}</${Button}></div>`}
    </dd>
    ${info.memoryOverflow && html`<dt>Mémoire</dt><dd class="text-warn">mémoire de sauvegarde pleine</dd>`}
  </dl>`;
}

/**
 * Boîtier « poste » posé sur le lecteur : on est au poste. Sa position sur le plan est validée avec le GPS
 * de l'appareil (téléphone, tablette).
 */
function PostePosition({ code }) {
  const st = useSettings();
  const [, redraw] = useState(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    startGps();
    return onGps(() => redraw((n) => n + 1));
  }, []);
  const pos = st.balises.find((b) => b.code === code)?.pos;
  const fix = gps.fix && Date.now() - gps.fix.at < 30000 ? gps.fix : null;
  const validate = async () => {
    setSaving(true);
    try {
      await setBalisePosition(code, { lat: fix.lat, lon: fix.lon, acc: Math.round(fix.acc), source: 'gps' });
      toast(`Position du poste ${code} validée au GPS (±${Math.round(fix.acc)} m).`, 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  return html`<div class="poste-pos mt">
    <div>
      <strong><${Icon} name="pin" size=${16} /> Position du poste ${code} sur le plan</strong>
      <div class="small">
        ${pos
          ? pos.source === 'gps'
            ? `GPS ±${pos.acc ?? '?'} m, le ${new Date(pos.at).toLocaleDateString('fr-FR')}`
            : `placé à la main le ${new Date(pos.at).toLocaleDateString('fr-FR')} (à préciser)`
          : 'pas encore placé'}
      </div>
      <div class="small muted">${fix ? `Votre position : ±${Math.round(fix.acc)} m${fix.acc > 30 ? ' (attendez un meilleur signal)' : ''}` : gps.error || 'Recherche du signal GPS…'}</div>
    </div>
    <${Button} small variant=${pos?.source === 'gps' ? 'secondary' : 'primary'} icon="crosshair" onClick=${validate} disabled=${!fix || fix.acc > 60 || saving}>
      Valider la position GPS${fix ? ` (±${Math.round(fix.acc)} m)` : ''}
    </${Button}>
  </div>`;
}

/** Balises connues de l'application : elles servent au choix des balises des circuits. */
function KnownBalises({ onPick }) {
  const st = useSettings();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const add = async () => {
    const { codes, bad } = parseCodeList(text);
    if (bad.length) return toast(`Numéros non compris : ${bad.join(', ')} (de 1 à 1023).`, 'warning');
    if (!codes.length) return;
    try {
      await addBalises(codes);
      setText('');
      toast(`${codes.length} balise${codes.length > 1 ? 's' : ''} ajoutée${codes.length > 1 ? 's' : ''}.`, 'success');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const del = async (code) => {
    const ok = await confirmDialog({
      title: 'Retirer la balise',
      message: `Retirer la balise ${code} de la liste ? Les circuits qui l'utilisent la gardent.`,
      confirmLabel: 'Retirer',
      danger: true,
    });
    if (ok) removeBalise(code).catch((e) => toast(e.message, 'error'));
  };
  const detail = (b) =>
    [
      `Balise ${b.code}`,
      b.serial && `boîtier n° ${b.serial}`,
      b.battery != null && `batterie ${b.battery} %`,
      b.drift != null && `horloge : ${fmtDrift(b.drift)}`,
      b.checkedAt && `contrôlée le ${new Date(b.checkedAt).toLocaleDateString('fr-FR')}`,
    ]
      .filter(Boolean)
      .join(' · ');
  const level = (b) => (b.battery == null ? 'unknown' : b.battery < 20 ? 'err' : b.battery < 40 ? 'warn' : 'ok');
  return html`<${Card}
    title=${`Balises connues (${st.balises.length})`}
    class="mt"
    actions=${html`<${Button} small icon=${editing ? 'check' : 'edit'} onClick=${() => setEditing(!editing)}>${editing ? 'Terminer' : 'Modifier la liste'}</${Button}>`}
  >
    <p class="muted small">
      ${editing
        ? 'Ajoutez des numéros (ex. : 51 ou 51-55) ou retirez une balise avec ×.'
        : 'Touchez une balise pour la programmer. Ce sont les balises proposées dans les circuits ; chaque boîtier « poste » lu ou programmé est ajouté ici avec sa batterie.'}
    </p>
    ${st.balises.length
      ? html`<div class="picker-grid balise-grid">
          ${st.balises.map(
            (b) => html`<span key=${b.code} class=${'balise-chip level-' + level(b)} title=${detail(b)}>
              <button type="button" class="balise-num" onClick=${() => !editing && onPick(b.code)} disabled=${editing}>${b.code}</button>
              ${editing && html`<button type="button" class="balise-del" title=${`Retirer la balise ${b.code}`} onClick=${() => del(b.code)}>×</button>`}
            </span>`
          )}
        </div>`
      : html`<p class="muted small">Aucune balise pour l'instant.</p>`}
    ${editing &&
    html`<div class="picker-add mt">
      <input class="input input-sm mono" value=${text} placeholder="51 ou 51-55" onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && add()} />
      <${Button} small icon="plus" onClick=${add} disabled=${!text.trim()}>Ajouter</${Button}>
    </div>`}
    <p class="muted small mt">Pastille de couleur : batterie du dernier contrôle (vert, orange, rouge ; gris si jamais contrôlée).</p>
  <//>`;
}

export function StationsPage() {
  const [tab, setTab] = useState('boitiers');
  return html`
    <${PageHeader} title="Boîtiers et puces" subtitle="Boîtiers : heure, batterie, fonction et numéro de poste. Puces : contenu et effacement.">
      ${!location.hash.startsWith('#/e/') && html`<${Button} icon="arrowLeft" onClick=${() => (location.hash = '#/')}>Accueil</${Button}>`}
    <//>
    <${StationPanel} />
    <div class="mt mb">
      <${Segmented}
        value=${tab}
        onChange=${setTab}
        options=${[
          { value: 'boitiers', label: 'Réglages des boîtiers', icon: 'settings' },
          { value: 'puces', label: 'Lecture des puces', icon: 'search' },
          { value: 'plan', label: 'Plan des postes', icon: 'map' },
        ]}
      />
    </div>
    ${tab === 'puces' ? html`<${ChipsPanel} />` : tab === 'plan' ? html`<${PlanTab} />` : html`<${StationsTab} />`}
  `;
}

function StationsTab() {
  const st = useStation();
  const [remote, setRemote] = useState(true);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState(null);
  const [mode, setMode] = useState(0x02);
  const [codeText, setCodeText] = useState('31');
  const [syncTime, setSyncTime] = useState(true);
  const [done, setDone] = useState(null); // dernier boîtier programmé (relu)
  const [confirmed, setConfirmed] = useState(null); // résumé « avant → après » de la dernière programmation
  const known = useSettings().boitiers;

  // Mémoire du boîtier (date du contrôle, mise à l'heure, programmation, batterie) : enregistrée dans les
  // réglages de l'application, conservée d'une mise à jour à l'autre.
  const record = (i, action) => {
    noteStationChecked({ ...i, drift: driftOf(i) }, action).catch(() => {});
    if (remote && isControlMode(i.mode) && i.code && gpsWasEnabled()) locatePoste(i.code);
  };

  // Le boîtier est posé sur le lecteur : on est donc au poste. Sa position est précisée avec le GPS.
  const locatePoste = (code) =>
    currentFix({ maxAcc: 40, wait: 15000 })
      .then((fix) => (fix ? refineBalisePosition(code, fix) : null))
      .then((pos) => {
        if (!pos) return;
        const moved = pos.previous ? ` (déplacé de ${Math.round(distanceM(pos.previous, pos))} m)` : '';
        toast(`Position du poste ${code} ${pos.previous ? 'précisée' : 'enregistrée'} au GPS : ±${pos.acc} m${moved}.`, 'success');
      })
      .catch(() => {});

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      const msg = humanError(e);
      toast(
        remote && (msg.includes('ne répond pas') || e.message === 'timeout')
          ? "Le boîtier ne répond pas : réveillez-le en y insérant une puce, posez-le contre le lecteur puis réessayez."
          : `Opération impossible : ${msg}`,
        'error'
      );
    } finally {
      setBusy(false);
    }
  };

  const read = () =>
    run(async () => {
      const i = await station.inspect(remote);
      if (remote && i.serial === station.info?.serial) throw new Error("c'est le lecteur lui-même qui a répondu");
      i.prev = stationInfo(i.serial); // contrôle précédent (avant celui-ci)
      i.checkedNow = Date.now();
      setInfo(i);
      setDone(null);
      setConfirmed(null);
      if (CONFIG_MODES.some((m) => m.value === i.mode)) setMode(i.mode);
      setCodeText(String(i.code));
      record(i, 'Contrôle');
      noteBaliseChecked({ ...i, drift: driftOf(i) }).catch(() => {});
    });

  // Mise à l'heure seule (sans toucher à la fonction ni au numéro)
  const syncClock = () =>
    run(async () => {
      const target = info || done;
      const c = await station.syncClock(remote);
      const next = { ...target, ...c, clockSetNow: Date.now() };
      if (info) setInfo(next);
      else setDone(next);
      record(next, "Mis à l'heure");
      noteBaliseChecked({ ...next, drift: driftOf(next) }).catch(() => {});
      toast(`Boîtier n° ${next.serial} mis à l'heure (${fmtDrift(driftOf(next))}).`, 'success');
    });

  const program = () =>
    run(async () => {
      const code = Number(codeText);
      if (!remote && mode !== MODE_READOUT) {
        const ok = await confirmDialog({
          title: 'Programmer le lecteur',
          message: `Le lecteur ne pourra plus lire les doigts s'il devient « ${modeLabel(mode)} ». Continuer ?`,
          confirmLabel: 'Programmer',
          danger: true,
        });
        if (!ok) return;
      }
      const { before, after } = await station.program(remote, { mode, code, syncTime, expectSerial: info?.serial || null });
      setConfirmed({ from: info ? settingLabel(before.mode, before.code) : null, to: settingLabel(after.mode, after.code), serial: after.serial, synced: syncTime });
      const shownAfter = { ...after, prev: info?.prev ?? stationInfo(after.serial), checkedNow: Date.now(), clockSetNow: syncTime ? Date.now() : null };
      setInfo(null);
      setDone(shownAfter);
      record({ ...after, synced: syncTime }, 'Programmé');
      noteBaliseChecked({ ...after, drift: driftOf(after) }).catch(() => {});
      toast(`Boîtier n° ${after.serial} programmé : ${modeLabel(after.mode)} ${after.code}${syncTime ? ', heure réglée' : ''}.`, 'success');
      if (isControlMode(mode)) setCodeText(String(Math.min(1023, code + 1))); // prêt pour le boîtier suivant
    });

  const codeNum = Number(codeText);
  const codeValid = Number.isInteger(codeNum) && codeNum >= 1 && codeNum <= 1023;
  const shown = info || done;
  // Boîtier lu : les réglages proposés partent de ses réglages actuels ; « Valider » n'écrit que s'ils changent.
  const changed = !!info && codeValid && (mode !== info.mode || codeNum !== info.code);
  const contactless = (m) => m >= 0x32 && m <= 0x34;

  return html`
    <div class="grid-2 stations-grid">
      <${Card} title="Boîtier à programmer">
        <${Segmented}
          value=${remote ? 'remote' : 'direct'}
          onChange=${(v) => {
            setRemote(v === 'remote');
            setInfo(null);
            setDone(null);
          }}
          options=${[
            { value: 'remote', label: 'Boîtier posé sur le lecteur' },
            { value: 'direct', label: 'Le lecteur lui-même' },
          ]}
        />
        ${remote
          ? html`<ol class="howto mt">
              <li><b>Réveillez</b> le boîtier en y insérant une puce (il bipe).</li>
              <li><b>Posez-le contre le lecteur</b> USB, zones de poinçonnage l'une contre l'autre, sans bouger.</li>
              <li>Cliquez sur <b>Lire le boîtier</b> : sa batterie et son heure s'affichent.</li>
              <li>Au besoin, <b>mettez-le à l'heure</b>, ou changez sa fonction ou son numéro puis <b>Valider les réglages</b>.</li>
            </ol>`
          : html`<p class="muted small mt">Le lecteur USB doit rester en fonction « Lecture » pour lire les doigts.</p>`}
        <div class="row-actions">
          <${Button} icon="search" onClick=${read} disabled=${!st.connected || busy}>${busy ? 'Communication…' : 'Lire le boîtier'}</${Button}>
        </div>
        ${confirmed &&
        html`<div class="alert alert-ok mt"><${Icon} name="check" /> <span>
          Boîtier n° ${confirmed.serial}${confirmed.from && confirmed.from !== confirmed.to ? html` : <s>${confirmed.from}</s> → ` : ' : '}<b>${confirmed.to}</b>, vérifié par relecture${confirmed.synced ? ', heure réglée' : ''}.
          Vous pouvez poser le boîtier suivant.
        </span></div>`}
        ${shown &&
        html`<div class="mt">
          ${!info && html`<p class="muted small">Dernier boîtier programmé :</p>`}
          <${InfoGrid} info=${shown} onSyncClock=${syncClock} busy=${busy} />
          ${remote && isControlMode(shown.mode) && shown.code && html`<${PostePosition} code=${shown.code} />`}
        </div>`}
      <//>

      <${Card} title=${info ? 'Réglages du boîtier lu' : 'Nouvelle programmation'}>
        ${info && html`<p class="muted small">
          Réglages actuels : <b>${settingLabel(info.mode, info.code)}</b> · contrôlé ${fmtWhen(info.checkedNow)}${info.prev?.checkedAt ? ` (précédent : ${fmtWhen(info.prev.checkedAt)})` : ''}.
          Modifiez la fonction ou le numéro, puis validez.
        </p>`}
        <${Field} label="Fonction">
          <select class="input" value=${mode} onChange=${(e) => setMode(Number(e.target.value))}>
            ${CONFIG_MODES.map((m) => html`<option value=${m.value}>${m.label}</option>`)}
          </select>
        <//>
        <${Field} label=${isControlMode(mode) ? 'Numéro de poste' : 'Numéro du boîtier'} hint=${isControlMode(mode) ? 'De 31 à 255 en général (1 à 1023 possible). Il augmente de 1 après chaque programmation.' : 'Numéro libre (ex. : 1 pour le départ, 2 pour l\'arrivée).'} error=${codeText && !codeValid ? 'Entre 1 et 1023' : ''}>
          <input class="input mono" value=${codeText} inputmode="numeric" onInput=${(e) => setCodeText(e.target.value)} />
        <//>
        <label class="check"><input type="checkbox" checked=${syncTime} onChange=${(e) => setSyncTime(e.target.checked)} /><span>Mettre le boîtier à l'heure de l'ordinateur (recommandé)</span></label>
        ${info &&
        (changed
          ? html`<div class="alert alert-warn mt"><${Icon} name="alert" /> <span>
              Changement : <s>${settingLabel(info.mode, info.code)}</s> → <b>${settingLabel(mode, codeNum)}</b>
              ${contactless(info.mode) && !contactless(mode) ? html`<br />Attention : le poinçonnage sans contact (SIAC) sera désactivé.` : ''}
            </span></div>`
          : html`<p class="muted small mt">Aucun changement par rapport au boîtier lu.</p>`)}
        <div class="row-actions">
          ${info
            ? html`<${Button} variant="primary" icon="check" onClick=${program} disabled=${!st.connected || busy || !changed}>Valider les réglages</${Button}>`
            : html`<${Button} variant="primary" icon="settings" onClick=${program} disabled=${!st.connected || busy || !codeValid}>Programmer ${remote ? 'le boîtier' : 'le lecteur'}</${Button}>`}
        </div>
        <p class="muted small mt">CO - P3OPS écrit la fonction et le numéro${syncTime ? ", règle l'heure" : ''}, puis relit le boîtier pour vérifier. Pour régler seulement l'heure : bouton « Mettre à l'heure », sous l'heure du boîtier.</p>
      <//>
    </div>

    <${KnownBalises}
      onPick=${(code) => {
        setMode(info && isControlMode(info.mode) ? info.mode : 0x02);
        setCodeText(String(code));
        setRemote(true);
        toast(`Balise ${code} choisie : posez le boîtier sur le lecteur, puis « Programmer le boîtier ».`, 'info');
      }}
    />

    <${Card} title=${`Boîtiers contrôlés (${known.length})`} pad=${false} class="mt">
      ${known.length
        ? html`<div class="table-wrap"><table class="table table-cards">
            <thead><tr><th>Dernier contrôle</th><th>Boîtier</th><th>Fonction</th><th class="num">N°</th><th>Batterie</th><th>Heure</th><th>Mis à l'heure</th></tr></thead>
            <tbody>
              ${[...known]
                .sort((a, b) => (b.checkedAt || 0) - (a.checkedAt || 0))
                .map(
                  (b) => html`<tr key=${b.serial}>
                    <td data-l="Contrôlé le">${b.checkedAt ? new Date(b.checkedAt).toLocaleDateString('fr-FR') : '—'} <span class="muted small mono">${b.checkedAt ? new Date(b.checkedAt).toLocaleTimeString('fr-FR').slice(0, 5) : ''}</span></td>
                    <td class="tc-main"><strong>${b.model || 'Boîtier'} <span class="mono">${b.serial}</span></strong></td>
                    <td>${b.mode != null ? modeLabel(b.mode) : '—'}</td>
                    <td class="num mono" data-l="N°">${b.code ?? ''}</td>
                    <td><${BatteryGauge} percent=${b.battery} /></td>
                    <td class=${b.drift != null && Math.abs(b.drift) > 2 ? 'text-warn' : ''}>${fmtDrift(b.drift)}</td>
                    <td data-l="Mis à l'heure le">${b.clockSetAt ? new Date(b.clockSetAt).toLocaleDateString('fr-FR') : html`<span class="muted">—</span>`}</td>
                  </tr>`
                )}
            </tbody>
          </table></div>`
        : html`<${EmptyState} icon="battery" title="Aucun boîtier contrôlé" text="Chaque boîtier lu, mis à l'heure ou programmé est enregistré ici avec la date du contrôle, sa batterie et son heure. Cette liste est conservée lors des mises à jour." />`}
    <//>
  `;
}
