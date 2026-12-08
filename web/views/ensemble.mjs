// Mode « Ensemble » (Soul Link de 2 à 4 joueurs) : ce que l'application montre – les cartes de l'Appel à un ami et du Pacte
// (partout dans l'application, comme celles de « jouer ensemble »), le bouton « Appeler un ami » de la vue Play (visible
// seulement en combat de dresseur, une fois le délai écoulé) et le bouton du Pacte. Le concentrateur est web/lib/ensemble.mjs.
import { html, useState, useEffect } from '/vendor/htm-preact.mjs';
import { useApp, Modal, Sprite } from '../lib/ui.mjs';
import { Icon } from '../lib/icons.mjs';
import { t } from '../lib/i18n.mjs';
import { speciesName } from '../lib/data.mjs';
import { players as getPlayers, areaName } from '../lib/run.mjs';
import { useEnsemble } from '../lib/ensemble.mjs';
import { ENS } from '/shared/ensemble.mjs';

const nameOf = (doc, manifest, slot) => getPlayers(doc, manifest)[slot]?.name || String(slot || '').toUpperCase();
const color = (slot) => (typeof document !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue(`--${slot}`).trim()) || '#ebe6da';
const minutes = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Se redessine chaque seconde (les compteurs à rebours et l'état du combat ne sont pas des événements). */
function useSeconde(actif = true) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!actif) return undefined;
    const id = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [actif]);
}

/** Pourquoi l'appel est refusé, en mots (`name` : l'ami). */
export function appelWhyText(why, name) {
  return {
    off: t('ens.why.off', 'Ensemble mode is off in this game.'),
    nogame: t('ens.why.nogame', 'Start your game here first.'),
    occupe: t('ens.why.busy', 'A call is already under way.'),
    dresseur: t('ens.why.trainer', 'Only in a battle against a trainer.'),
    delai: t('ens.why.delay', 'Not yet – the next call is possible in a while.'),
    absent: t('ens.why.absent', '{name} isn’t online.', { name }),
    declined: t('ens.why.declined', '{name} doesn’t want to lend a Pokémon right now.', { name }),
    refused: t('ens.why.refused', '{name} can’t right now.', { name }),
    combat: t('ens.why.combat', '{name} is in a battle too.', { name }),
    busy: t('ens.why.theirBusy', '{name} is already busy with a loan.', { name }),
    noteam: t('ens.why.noteam', '{name} has no Pokémon to spare.', { name }),
    reserve: t('ens.why.reserve', '{name}’s game couldn’t set the Pokémon aside.', { name }),
    expired: t('ens.why.expired', '{name} didn’t answer in time.', { name }),
    cancel: t('ens.why.cancel', 'Called off.'),
    fin: t('ens.why.over', 'The battle was over before the Pokémon arrived.'),
    ecriture: t('ens.why.write', 'The game couldn’t take the Pokémon – nothing was lent.'),
    refus: t('ens.why.rom', 'The game refused the loan – it came too late.'),
    invalid: t('ens.why.invalid', 'The Pokémon sent was damaged – nothing was lent.'),
  }[why] || t('ens.why.other', 'The call failed – nothing was lent.');
}

export function pacteWhyText(why) {
  return {
    off: t('ens.pw.off', 'Ensemble mode is off in this game.'),
    occupe: t('ens.pw.busy', 'A pact is already being decided.'),
    absent: t('ens.pw.absent', 'All players must be online.'),
    badge: t('ens.pw.badge', 'No pact left: one per badge all of you have.'),
    aucunmort: t('ens.pw.nodead', 'No dead link to bring back.'),
    aucunvivant: t('ens.pw.noalive', 'No living link to sacrifice.'),
    lien: t('ens.pw.link', 'These links can’t be used for a pact.'),
    refus: t('ens.pw.refused', 'Someone said no.'),
    delai: t('ens.pw.late', 'Not everyone answered in time.'),
    ranimer: t('ens.pw.revive', 'A Pokémon couldn’t be revived in time – nothing changed.'),
    concurrent: t('ens.pw.concurrent', 'Another pact was proposed at the same moment.'),
    busy: t('ens.pw.theirBusy', 'Someone else was deciding another pact.'),
  }[why] || t('ens.pw.other', 'The pact failed – nothing changed.');
}

/** Pourquoi le rangement au PC n'a pas eu lieu, en mots (`box` : la boîte). */
export function cimetiereWhyText(why, box) {
  return {
    pleine: t('ens.cim.err.full', 'The PC boxes 1 to {box} are full – make room, then try again.', { box }),
    ecriture: t('ens.cim.err.write', 'The game didn’t take the change – nothing was moved.'),
    illisible: t('ens.cim.err.read', 'Your team can’t be read right now – it will try again.'),
    unsafe: t('ens.cim.err.safe', 'Not now – close menus and texts first.'),
    dernier: t('ens.cim.err.last', 'It is your last Pokémon – it stays in your team.'),
    pasdepause: t('ens.cim.err.pause', 'This player can’t move Pokémon without risk while the game runs – use “Move to the graveyard” from the file instead.'),
    absent: t('ens.cim.err.gone', 'It isn’t in your team any more.'),
    inactif: t('ens.why.off', 'Ensemble mode is off in this game.'),
  }[why] || t('ens.cim.err.other', 'The move to the PC failed – nothing was changed.');
}
const noms = (liste) => liste.map((m) => speciesName(m.espece)).join(', ');

// ---- les cartes ----------------------------------------------------------------------------------------------------------

/** L'Appel à un ami et le Pacte, en bas de l'application (à monter une fois, à côté de TogetherCards). */
export function EnsembleCards() {
  const { link, doc, manifest, me } = useApp();
  const h = useEnsemble(link);
  const cim = !!h && h.actif() ? h.cimetiere() : null;
  const cimVisible = !!cim && (cim.occupe || !!cim.dernier || !!cim.retour || !!cim.erreur || cim.attend || (cim.morts.length > 0 && !cim.auto && !cim.reporte));
  const ouvert = !!h && h.actif() && (!!h.appel.sortant || !!h.appel.entrant || h.appel.prets.size > 0 || !!h.pacte.courant || cimVisible);
  useSeconde(ouvert);
  if (!h || !doc || !manifest || !ouvert) return null;
  const { sortant, entrant } = h.appel;
  const prets = [...h.appel.prets.values()];
  const p = h.pacte.courant;
  return html`<div class="tg-cards ens-cards" role="region" aria-label=${t('ens.cards', 'Ensemble')}>
    ${p && html`<${PacteCard} h=${h} p=${p} me=${me} doc=${doc} manifest=${manifest} />`}
    ${cimVisible && html`<${CimetiereCard} h=${h} cim=${cim} />`}
    ${entrant && html`<${OffreCard} h=${h} e=${entrant} doc=${doc} manifest=${manifest} />`}
    ${sortant && html`<${AppelCard} g=${sortant} h=${h} doc=${doc} manifest=${manifest} />`}
    ${prets.map((x) => html`<${PretCard} key=${x.id} x=${x} doc=${doc} manifest=${manifest} />`)}
  </div>`;
}

/** Mon appel : l'attente, puis le Pokémon reçu, ou ce qui l'a fait échouer. */
function AppelCard({ g, h, doc, manifest }) {
  const nom = nameOf(doc, manifest, g.to);
  const reste = Math.max(0, (g.until || 0) - h.now());
  const ligne = {
    demande: t('ens.call.waiting', 'Waiting for {name} to choose a Pokémon …', { name: nom }),
    depot: t('ens.call.loading', 'Receiving the Pokémon …'),
    pret: g.espece ? t('ens.call.lent', '{name} lends you {mon}.', { name: nom, mon: speciesName(g.espece) }) : t('ens.call.lentNoName', '{name} lends you a Pokémon.', { name: nom }),
    done: g.ko ? t('ens.call.ko', 'It fainted – it is gone for good, and so is its whole link.') : t('ens.call.back', 'It went back to {name}.', { name: nom }),
  }[g.phase] || appelWhyText(g.why || g.phase, nom);
  const ton = g.phase === 'done' && !g.ko ? 'ok' : g.end && !(g.phase === 'done' && !g.ko) ? 'bad' : '';
  return html`<section class=${`tg-card ${ton}`} style=${`--c:${color(g.to)}`} aria-live="polite">
    <h4><${Icon} name="signal" size=${14} /><span class="grow">${t('ens.call.title', 'Call a friend: {name}', { name: nom })}</span></h4>
    <div class="tg-say">${ligne}</div>
    ${g.phase === 'demande' && html`<div class="tg-time" aria-hidden="true"><i style=${`width:${(reste / (ENS.appel.askMs + ENS.appel.graceMs)) * 100}%`}></i></div>
      <div class="row tg-actions"><button class="btn small ghost" onClick=${() => h.appel.annuler()}>${t('common.cancel', 'Cancel')}</button></div>`}
  </section>`;
}

/** Chez l'ami : la fenêtre de réponse, 30 secondes pour choisir un Pokémon de son équipe. */
function OffreCard({ h, e, doc, manifest }) {
  const [err, setErr] = useState('');
  const nom = nameOf(doc, manifest, e.from);
  if (e.end) {
    const ligne = e.end === 'accepte' ? null : e.end === 'declined' ? t('ens.offer.declined', 'You said no.') : e.end === 'expired' ? t('ens.offer.expired', 'Too late.') : e.end === 'combat' ? t('ens.offer.combat', 'You were in a battle.') : e.end === 'withdrawn' ? t('ens.offer.withdrawn', '{name} gave up.', { name: nom }) : appelWhyText(e.end, nom);
    return ligne ? html`<section class="tg-card" style=${`--c:${color(e.from)}`}><h4><${Icon} name="signal" size=${14} /><span class="grow">${t('ens.offer.title', '{name} calls you', { name: nom })}</span></h4><div class="tg-say">${ligne}</div></section>` : null;
  }
  const reste = Math.max(0, e.until - h.now());
  const liste = h.appel.eligibles();
  const choisir = async (index) => {
    const r = await h.appel.repondre(e.id, index);
    setErr(r?.error ? { unsafe: t('ens.offer.unsafe', 'Not now – close menus and texts, then try again.'), combat: appelWhyText('combat', nom), mon: t('ens.offer.mon', 'This Pokémon can’t be lent.'), reserve: appelWhyText('reserve', nom), expire: t('ens.offer.expired', 'Too late.') }[r.error] || '' : '');
  };
  return html`<section class="tg-card ens-offre" style=${`--c:${color(e.from)}`} aria-live="assertive">
    <h4><${Icon} name="signal" size=${14} /><span class="grow">${t('ens.offer.title', '{name} calls you', { name: nom })}</span><span class="tg-what mono">${minutes(reste)}</span></h4>
    <div class="tg-say">${t('ens.offer.ask', '{name} is in a trainer battle and needs help. Lend a Pokémon until the battle ends? It comes back with its HP and PP – and if it faints there, it is dead for you and your whole link.', { name: nom })}</div>
    <div class="tg-time" aria-hidden="true"><i style=${`width:${(reste / ENS.appel.askMs) * 100}%`}></i></div>
    <div class="tg-items ens-equipe" role="listbox" aria-label=${t('ens.offer.team', 'Your team')}>
      ${liste.length ? liste.map((m) => html`<button type="button" role="option" class="tg-item" onClick=${() => choisir(m.index)}>
        <${Sprite} id=${m.espece} size=${32} /><span class="grow ellipsis">${m.surnom || speciesName(m.espece)} <span class="tiny muted">${t('common.lv', 'Lv')} ${m.niveau}</span></span>
        <span class="mono tiny muted">${m.pv}/${m.pvMax}</span>${m.area ? html`<${Icon} name="link" size=${12} />` : null}</button>`)
        : html`<p class="small muted">${t('ens.offer.none', 'No Pokémon to spare.')}</p>`}
    </div>
    ${err && html`<p class="small warning" role="alert">${err}</p>`}
    <div class="row tg-actions"><button class="btn small ghost" onClick=${() => h.appel.repondre(e.id, null)}>${t('ens.offer.no', 'No thanks')}</button></div>
  </section>`;
}

/** Mon Pokémon prêté : il revient à la fin du combat. */
function PretCard({ x, doc, manifest }) {
  const nom = nameOf(doc, manifest, x.a);
  const ligne = x.end
    ? (x.ko ? t('ens.loan.ko', '{mon} fainted in {name}’s battle – its link is dead.', { mon: speciesName(x.sp), name: nom }) : t('ens.loan.back', '{mon} is back in your team.', { mon: speciesName(x.sp) }))
    : x.erreur ? t('ens.loan.wait', '{mon} is back, but your game can’t take it yet: {why}', { mon: speciesName(x.sp), why: x.erreur === 'pleine' ? t('ens.loan.full', 'free a spot in your team') : t('ens.loan.safe', 'wait until you are free') })
      : t('ens.loan.out', '{mon} is with {name} until their battle ends.', { mon: speciesName(x.sp), name: nom });
  return html`<section class=${`tg-card ${x.end ? (x.ko ? 'bad' : 'ok') : ''}`} style=${`--c:${color(x.a)}`} aria-live="polite">
    <h4><${Sprite} id=${x.sp} size=${28} /><span class="grow">${t('ens.loan.title', 'On loan to {name}', { name: nom })}</span></h4>
    <div class="tg-say">${ligne}</div>
  </section>`;
}

/** Le vote du Pacte : une pastille par joueur, ma réponse. */
function PacteCard({ h, p, me, doc, manifest }) {
  const lien = (a) => areaName(doc, manifest, a);
  const slots = h.slots();
  const reste = Math.max(0, p.until - h.now());
  const etat = (s) => (p.votes[s] === true ? 'ok' : p.votes[s] === false ? 'bad' : '');
  const fin = p.end ? (p.end === 'done' ? t('ens.pact.done', 'The pact is sealed.') : pacteWhyText(p.why)) : null;
  return html`<section class=${`tg-card ens-pacte ${p.end === 'done' ? 'ok' : p.end ? 'bad' : ''}`} style=${`--c:${color(p.par)}`} aria-live="assertive">
    <h4><${Icon} name="grave" size=${14} /><span class="grow">${t('ens.pact.title', 'Resurrection pact')}</span>${!p.end && html`<span class="tg-what mono">${minutes(reste)}</span>`}</h4>
    <div class="tg-say">${t('ens.pact.what', '{name} proposes: bring back {back} and sacrifice {give}. All the Pokémon of {give} die.', { name: nameOf(doc, manifest, p.par), back: lien(p.ret), give: lien(p.vie) })}</div>
    <div class="row ens-votes">${slots.map((s) => html`<span class=${`tg-chip ens-vote ${etat(s)}`}>${nameOf(doc, manifest, s)}: ${p.votes[s] === true ? '✓' : p.votes[s] === false ? '✗' : '…'}</span>`)}</div>
    ${fin && html`<div class="tg-say">${fin}</div>`}
    ${!p.end && p.phase === 'vote' && p.votes[me] === undefined && html`<div class="row tg-actions">
      <button class="btn small ghost" onClick=${() => h.pacte.voter(p.id, false)}>${t('ens.pact.no', 'Refuse')}</button>
      <button class="btn small primary" onClick=${() => h.pacte.voter(p.id, true)}>${t('ens.pact.yes', 'Accept')}</button></div>`}
    ${!p.end && p.phase !== 'vote' && html`<div class="tg-say">${t('ens.pact.reviving', 'Reviving the Pokémon …')}</div>`}
  </section>`;
}

/**
 * Le cimetière : mes Pokémon morts (au sens du Soul Link) vont au PC, boîte 18. Une notification et un clic, ou tout seul si
 * le réglage « automatique » est coché (gardé par joueur dans le document de la partie).
 */
function CimetiereCard({ h, cim }) {
  const n = cim.morts.length;
  const reste = !!cim.dernier?.gardes?.length;
  let ligne;
  let ton = '';
  if (cim.occupe) ligne = t('ens.cim.busy', 'Moving them to the PC …');
  else if (cim.erreur && n) { ligne = cimetiereWhyText(cim.erreur, cim.boite); ton = cim.erreur === 'dernier' ? '' : 'bad'; }
  else if (cim.dernier) {
    const l = cim.dernier.ranges;
    ligne = l.length === 1 ? t('ens.cim.done1', '{names} is now in box {box} of the PC.', { names: noms(l), box: cim.dernier.boite }) : t('ens.cim.doneN', '{names} are now in box {box} of the PC.', { names: noms(l), box: cim.dernier.boite });
    ton = 'ok';
  } else if (cim.retour) {
    ligne = cim.retour.revenu ? t('ens.cim.back', '{mon} is back in your team.', { mon: cim.retour.espece ? speciesName(cim.retour.espece) : '…' }) : t('ens.cim.stays', '{mon} stays in box {box} of the PC – take it back there.', { mon: cim.retour.espece ? speciesName(cim.retour.espece) : '…', box: cim.retour.boite || cim.boite });
    ton = 'ok';
  } else if (cim.attend) ligne = t('ens.cim.wait', 'It will move as soon as your game is free on the map.');
  else ligne = n === 1 ? t('ens.cim.one', '{names} is dead – box {box} of the PC.', { names: noms(cim.morts), box: cim.boite }) : t('ens.cim.many', '{n} dead Pokémon – box {box} of the PC.', { n, box: cim.boite });
  const demande = n > 0 && !cim.occupe && !cim.dernier && !cim.retour && !cim.attend;
  return html`<section class=${`tg-card ens-cim ${ton}`} aria-live="polite">
    <h4><${Icon} name="grave" size=${14} /><span class="grow">${t('ens.cim.title', 'Graveyard')}</span></h4>
    <div class="tg-say">${ligne}</div>
    ${demande && html`<div class="row tg-actions">
      <button class="btn small ghost" onClick=${() => h.plusTard()}>${t('ens.cim.later', 'Later')}</button>
      <button class="btn small primary" disabled=${!cim.sure && cim.erreur === 'pasdepause'} onClick=${() => h.ranger()}>${t('ens.cim.put', 'Move')}</button></div>`}
    ${demande && html`<label class="small tg-check"><input type="checkbox" checked=${cim.auto} onChange=${(e) => h.setCimetiereAuto(e.target.checked)} /> ${t('ens.cim.auto', 'Move them automatically')}</label>`}
    ${reste && html`<div class="small muted">${t('ens.cim.last', '{mon} stays in your team: it is your last Pokémon.', { mon: noms(cim.morts.filter((m) => cim.dernier.gardes.includes(m.cle))) })}</div>`}
  </section>`;
}

// ---- les boutons de la vue Play ----------------------------------------------------------------------------------------

/** « Cimetière » : où en sont mes Pokémon morts, et le réglage « automatique ». */
export function CimetiereButton() {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  const [ouvert, setOuvert] = useState(false);
  useSeconde(!!h && h.actif());
  if (!h || !doc || !manifest || !h.actif()) return null;
  const n = h.cimetiere().morts.length;
  return html`<button type="button" class="btn small ghost tg-ping ens-cim-btn" onClick=${() => setOuvert(true)}
    title=${t('ens.cim.hint', 'Dead Pokémon go to the PC (box 18) without leaving the game.')}>
    <${Icon} name="grave" size=${12} />${n ? t('ens.cim.button', 'Graveyard ({n})', { n }) : t('ens.cim.buttonNone', 'Graveyard')}</button>
    ${ouvert && html`<${CimetiereDialog} onClose=${() => setOuvert(false)} />`}`;
}

export function CimetiereDialog({ onClose }) {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  useSeconde(true);
  if (!h || !doc || !manifest) return null;
  const c = h.cimetiere();
  return html`<${Modal} open=${true} onClose=${onClose} title=${t('ens.cim.dialog', 'Graveyard')}
    footer=${html`<button class="btn ghost" onClick=${onClose}>${t('common.close', 'Close')}</button>
      <button class="btn primary" disabled=${!c.morts.length || c.occupe} onClick=${() => h.ranger()}>${t('ens.cim.put', 'Move')}</button>`}>
    <div class="stack">
      <p class="small muted">${t('ens.cim.how', 'When a link dies, your Pokémon of that link go to the PC (box {box}, then the boxes before it) – you do not have to go to a Pokémon Center. It only happens while the game is free on the map, never your last Pokémon. A Pokémon brought back by a pact returns to your team if there is room.', { box: c.boite })}</p>
      <label class="small tg-check"><input type="checkbox" checked=${c.auto} onChange=${(e) => h.setCimetiereAuto(e.target.checked)} /> ${t('ens.cim.auto', 'Move them automatically')}</label>
      <p class="small muted">${t('ens.cim.autoHint', 'Without this, you are asked each time (one click).')}</p>
      <div class="tg-items">${c.morts.length ? c.morts.map((m) => html`<div class="tg-item"><${Sprite} id=${m.espece} size=${28} /><span class="grow ellipsis">${speciesName(m.espece)} <span class="tiny muted">${t('common.lv', 'Lv')} ${m.niveau}</span></span></div>`)
        : html`<p class="small muted">${t('ens.cim.none', 'No dead Pokémon in your team.')}</p>`}</div>
      ${c.erreur && html`<p class="small warning" role="alert">${cimetiereWhyText(c.erreur, c.boite)}</p>`}
    </div>
  <//>`;
}

/** « Appeler un ami » : seulement en combat de dresseur et quand le délai est écoulé. */
export function AppelAmiButton() {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  const [ouvert, setOuvert] = useState(false);
  useSeconde(!!h && h.actif());
  if (!h || !doc || !manifest || !h.actif() || h.appel.pourquoi() !== null) return null;
  return html`<button type="button" class="btn small ghost tg-ping ens-appel" onClick=${() => setOuvert(true)}
    title=${t('ens.call.hint', 'Ask a teammate to lend you a Pokémon until this trainer battle ends.')}>
    <${Icon} name="signal" size=${12} />${t('ens.call.button', 'Call a friend')}</button>
    ${ouvert && html`<${AppelDialog} onClose=${() => setOuvert(false)} />`}`;
}

/** Choisir l'ami à appeler. */
export function AppelDialog({ onClose }) {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  const [err, setErr] = useState('');
  useSeconde(true);
  if (!h || !doc || !manifest) return null;
  const amis = h.amis();
  const appeler = (slot) => {
    const r = h.appel.appeler(slot);
    if (r?.error) setErr(appelWhyText(r.error, nameOf(doc, manifest, slot)));
    else onClose();
  };
  return html`<${Modal} open=${true} onClose=${onClose} title=${t('ens.call.dialog', 'Call a friend')}
    footer=${html`<button class="btn ghost" onClick=${onClose}>${t('common.cancel', 'Cancel')}</button>`}>
    <div class="stack">
      <p class="small muted">${t('ens.call.how', 'Your teammate has 30 seconds to pick a Pokémon from their team. It joins your battle, goes back to them afterwards with its HP and PP – and if it faints, it is dead for them and for the whole link. You can call once every 15 minutes of play.')}</p>
      <div class="tg-items" role="listbox">${amis.map((a) => html`<button type="button" role="option" class="tg-item" disabled=${!a.enLigne} onClick=${() => appeler(a.slot)} style=${`--c:${color(a.slot)}`}>
        <span class="grow ellipsis">${nameOf(doc, manifest, a.slot)}</span>
        <span class="tiny muted">${!a.enLigne ? t('ens.friend.offline', 'offline') : a.enCombat ? t('ens.friend.battle', 'in a battle') : t('ens.friend.free', 'free')}</span></button>`)}</div>
      ${err && html`<p class="small warning" role="alert">${err}</p>`}
    </div>
  <//>`;
}

/** « Pacte » : proposer de ramener un lien mort en sacrifiant un lien vivant. */
export function PacteButton() {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  const [ouvert, setOuvert] = useState(false);
  useSeconde(!!h && h.actif());
  if (!h || !doc || !manifest || !h.actif()) return null;
  const why = h.pacte.pourquoi();
  const n = h.pacte.disponibles();
  return html`<button type="button" class="btn small ghost tg-ping ens-pacte-btn" disabled=${!!why} onClick=${() => setOuvert(true)}
    title=${why ? pacteWhyText(why) : t('ens.pact.hint', 'Bring a dead link back by sacrificing a living one – every player must agree.')}>
    <${Icon} name="grave" size=${12} />${t('ens.pact.button', 'Pact ({n})', { n })}</button>
    ${ouvert && html`<${PacteDialog} onClose=${() => setOuvert(false)} />`}`;
}

export function PacteDialog({ onClose }) {
  const { link, doc, manifest } = useApp();
  const h = useEnsemble(link);
  const [ret, setRet] = useState(null);
  const [vie, setVie] = useState(null);
  const [err, setErr] = useState('');
  if (!h || !doc || !manifest) return null;
  const { morts, vivants } = h.pacte.candidats();
  const proposer = () => {
    const r = h.pacte.proposer(ret, vie);
    if (r?.error) setErr(pacteWhyText(r.error));
    else onClose();
  };
  const liste = (zones, cle, set) => html`<div class="tg-items" role="listbox">${zones.map((a) => html`<button type="button" role="option" aria-selected=${cle === a} class=${`tg-item ${cle === a ? 'on' : ''}`} onClick=${() => set(a)}>
    <span class="grow ellipsis">${areaName(doc, manifest, a)}</span></button>`)}</div>`;
  return html`<${Modal} open=${true} onClose=${onClose} title=${t('ens.pact.dialog', 'Resurrection pact')}
    footer=${html`<button class="btn ghost" onClick=${onClose}>${t('common.cancel', 'Cancel')}</button>
      <button class="btn primary" disabled=${!ret || !vie} onClick=${proposer}>${t('ens.pact.propose', 'Propose to the team')}</button>`}>
    <div class="stack">
      <p class="small muted">${t('ens.pact.how', 'One pact for each badge all of you have. Every player must accept; all the Pokémon of the sacrificed link die.')}</p>
      <h4 class="small">${t('ens.pact.back', 'Bring back')}</h4>${liste(morts, ret, setRet)}
      <h4 class="small">${t('ens.pact.give', 'Sacrifice')}</h4>${liste(vivants, vie, setVie)}
      ${err && html`<p class="small warning" role="alert">${err}</p>`}
    </div>
  <//>`;
}
