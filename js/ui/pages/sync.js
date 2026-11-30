// Réglage et état de la synchronisation entre appareils (PC, tablette, espace web).
import { html, useEffect, useState } from '../../lib.js';
import { bus, confirmDialog, toast } from '../../core/bus.js';
import { remoteStatus, setupSync, stopSync, sync, syncConfig, syncNow, startSync } from '../../core/sync.js';
import { Button, Field, Icon, Modal } from '../components.js';

/** État de la synchronisation, mis à jour en direct. */
export function useSync() {
  const [s, setS] = useState({ ...sync });
  useEffect(() => bus.on('sync', (x) => setS({ ...x })), []);
  return s;
}

export function syncLabel(s, conf = syncConfig()) {
  if (!conf?.on) return 'Non activée';
  if (s.status === 'syncing') return 'Synchronisation…';
  if (s.status === 'offline') return 'Hors réseau : modifications en attente';
  if (s.status === 'error') return s.message || 'Erreur';
  if (s.lastAt) return `À jour (${new Date(s.lastAt).toLocaleTimeString('fr-FR').slice(0, 5)})`;
  return 'Activée';
}

const defaultName = () => {
  const ua = navigator.userAgent;
  if (window.__P3OPS_APK) return 'Tablette';
  if (/Android|iPhone|iPad/i.test(ua)) return 'Téléphone';
  return 'PC';
};

export function SyncModal({ onClose }) {
  const s = useSync();
  const conf = syncConfig();
  const [remote, setRemote] = useState(null); // { initialized }
  const [code, setCode] = useState('');
  const [code2, setCode2] = useState('');
  const [name, setName] = useState(conf?.name || defaultName());
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (conf?.on) return;
    remoteStatus()
      .then(setRemote)
      .catch(() => setErr('Pas de connexion à l’espace en ligne : vérifiez le réseau.'));
  }, []);

  const creating = remote && !remote.initialized;
  const submit = async () => {
    setErr('');
    if (code.trim().length < 10) return setErr('Le code doit faire au moins 10 caractères.');
    if (creating && code !== code2) return setErr('Les deux saisies du code sont différentes.');
    setBusy(true);
    try {
      await setupSync({ code, deviceName: name.trim() || defaultName(), create: creating });
      toast(creating ? 'Code de l’unité enregistré : synchronisation activée.' : 'Synchronisation activée sur cet appareil.', 'success');
      setCode('');
      setCode2('');
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    const ok = await confirmDialog({
      title: 'Arrêter la synchronisation',
      message: 'Cet appareil n’échangera plus ses données. Ses données restent sur l’appareil. Pour reprendre, il faudra saisir à nouveau le code de l’unité.',
      confirmLabel: 'Arrêter',
    });
    if (ok) stopSync();
  };

  return html`<${Modal}
    title="Synchronisation entre appareils"
    onClose=${onClose}
    footer=${conf?.on
      ? html`<${Button} variant="ghost" onClick=${stop}>Arrêter sur cet appareil</${Button}><span class="spacer"></span>
          <${Button} icon="refresh" onClick=${() => syncNow()} disabled=${s.status === 'syncing'}>Synchroniser maintenant</${Button}>
          <${Button} variant="primary" onClick=${onClose}>Fermer</${Button}>`
      : html`<${Button} onClick=${onClose}>Annuler</${Button}>
          <${Button} variant="primary" icon="check" onClick=${submit} disabled=${busy || !remote}>${busy ? 'Vérification…' : creating ? 'Enregistrer le code et activer' : 'Activer la synchronisation'}</${Button}>`}
  >
    <p>
      Les courses, lectures de puces, circuits, barèmes, balises (et leur position sur le plan) et boîtiers contrôlés
      sont échangés automatiquement entre le PC, les tablettes et l’espace web, dès qu’un appareil a du réseau.
      Sans réseau, les modifications attendent et partent plus tard.
    </p>
    ${conf?.on
      ? html`<div class=${'sync-state sync-' + s.status}>
          <${Icon} name=${s.status === 'error' ? 'alert' : s.status === 'offline' ? 'unlink' : 'refresh'} />
          <div><strong>${syncLabel(s, conf)}</strong>${s.message && s.status === 'ok' ? html`<div class="muted small">${s.message}</div>` : ''}
          <div class="muted small">Cet appareil : ${conf.name}</div></div>
        </div>`
      : html`
          ${remote &&
          html`<p class="muted small">
            ${creating
              ? 'Premier appareil : choisissez le code de l’unité (au moins 10 caractères, comme un mot de passe). Il protège les données en ligne : notez-le, il faudra le saisir sur chaque autre appareil (PC, tablettes, téléphones).'
              : 'Saisissez le code de l’unité (celui choisi sur le premier appareil).'}
          </p>`}
          <${Field} label="Nom de cet appareil" hint="Ex. : PC du bureau, Tablette 2…">
            <input class="input" value=${name} onInput=${(e) => setName(e.target.value)} />
          <//>
          <${Field} label="Code de l’unité">
            <div class="code-row">
              <input class="input" type=${show ? 'text' : 'password'} autocomplete="off" value=${code} onInput=${(e) => setCode(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && !creating && submit()} />
              <${Button} small variant="ghost" onClick=${() => setShow(!show)}>${show ? 'Masquer' : 'Afficher'}</${Button}>
            </div>
          <//>
          ${creating &&
          html`<${Field} label="Code de l’unité (à nouveau)">
            <input class="input" type=${show ? 'text' : 'password'} autocomplete="off" value=${code2} onInput=${(e) => setCode2(e.target.value)} onKeyDown=${(e) => e.key === 'Enter' && submit()} />
          <//>`}
          ${err && html`<p class="text-err">${err}</p>`}
        `}
    <p class="muted small">
      Données hébergées en France (Supabase, Paris). Seule une empreinte du code est gardée en ligne : sans le code,
      les données ne sont pas lisibles. Si deux appareils modifient le même élément, la modification la plus récente l’emporte.
    </p>
  <//>`;
}

/** Démarrage automatique (si déjà activée sur cet appareil). */
export function initSync() {
  if (syncConfig()?.on) startSync();
}
