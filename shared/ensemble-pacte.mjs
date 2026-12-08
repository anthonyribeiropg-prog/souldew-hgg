// Mode « Ensemble » : le Pacte de résurrection (`PacteDesk`). Sans navigateur ; les tests branchent trois bureaux.
//
// Règle : une fois par badge commun (le plus petit nombre d'arènes battues des joueurs), l'équipe peut ramener UN lien
// Soul Link mort en sacrifiant UN lien vivant (les Pokémon des trois joueurs de ce lien meurent). Les trois joueurs
// doivent accepter.
//
//   n'importe qui    proposer(ret, vie)          → p-prop à tous ; le proposeur vote oui d'office
//   chacun           voter(id, ok)               → p-vote à tous (refus d'office si le pacte n'est pas valable ici)
//   le proposeur     voit les trois « oui »      → p-go : chacun RELÈVE son Pokémon du lien à ramener (mem.ranimer : PV remplis,
//                                                  altération ôtée) pour que la lecture suivante de l'équipe ne le déclare
//                                                  pas mort de nouveau, et répond p-ready
//   le proposeur     voit les trois p-ready      → écrit le pacte dans le document (`ens:pacte:<id>`, « en cours »), `revive`
//                                                  du lien mort, `markDead` du lien sacrifié, puis « fait » ; p-fin
//   un refus, un délai ou un Pokémon impossible à relever : p-fin sans rien changer dans le document
//
// Si le proposeur s'arrête entre l'écriture du pacte et la fin, n'importe quel ordinateur termine le travail
// (`reconcile` : les deux effets sont idempotents) : le document de la partie en est la mémoire.

import { ENS, newId, okId, okWhy, unpackProp } from './ensemble.mjs';

const OUVERT = (x) => !!x && !x.end;

/**
 * - me, slots (tous les joueurs de la partie, moi compris), send(m), now()
 * - mem        MemoireEnsemble (ou null) : `ranimer`
 * - actif()    le mode est-il actif ? ; presents(slot) : ce joueur est-il en ligne ?
 * - communs()  le nombre de badges communs
 * - ledger     { pactes() → [[id, rec]], ecrirePacte(id, rec) }
 * - liens      { zones() → [{ area, morte }] (les liens complets), cleDe(area, slot), revivre(area), mourir(area, opts) }
 * Événements : fn({ type: 'change' | 'fin', pacte }).
 */
export class PacteDesk {
  constructor({ me, slots, send, now = () => Date.now(), mem = null, actif = () => true, presents = () => true, communs, ledger, liens, id = newId }) {
    Object.assign(this, { me, slots, send, now, mem, actif, presents, communs, ledger, liens, makeId: id });
    this.courant = null;
    this.listeners = new Set();
    this.occupe = false;
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  _emit(type = 'change') {
    for (const fn of this.listeners) {
      try {
        fn({ type, pacte: this.courant });
      } catch (e) {
        console.warn('pacte listener', e);
      }
    }
    if (type !== 'change') this._emit('change');
  }

  // ---- les droits ----------------------------------------------------------------------------------------------------
  /** Les pactes déjà faits (ou en train de l'être) : le compte. */
  utilises() {
    return this.ledger.pactes().filter(([, r]) => r?.state === 'applying' || r?.state === 'done').length;
  }
  /** Combien de pactes l'équipe peut encore faire. */
  disponibles() {
    const c = this.communs();
    if (ENS.pacte.cumul) return Math.max(0, c - this.utilises());
    return c > 0 && !this.ledger.pactes().some(([, r]) => (r?.state === 'applying' || r?.state === 'done') && r.n === c) ? 1 : 0;
  }
  /** Les liens que l'on peut ramener (morts) et ceux que l'on peut sacrifier (vivants). */
  candidats() {
    const zones = this.liens.zones();
    return { morts: zones.filter((z) => z.morte).map((z) => z.area), vivants: zones.filter((z) => !z.morte).map((z) => z.area) };
  }
  /** Pourquoi je ne peux pas proposer (null : je peux). */
  pourquoi() {
    if (!this.actif()) return 'off';
    if (OUVERT(this.courant)) return 'occupe';
    if (this.slots.some((s) => s !== this.me && !this.presents(s))) return 'absent';
    if (this.disponibles() <= 0) return 'badge';
    const c = this.candidats();
    if (!c.morts.length) return 'aucunmort';
    if (!c.vivants.length) return 'aucunvivant';
    return null;
  }
  _valable(ret, vie) {
    const c = this.candidats();
    return ret !== vie && c.morts.includes(ret) && c.vivants.includes(vie);
  }

  // ---- proposer et voter ---------------------------------------------------------------------------------------------
  proposer(ret, vie) {
    const why = this.pourquoi();
    if (why) return { error: why };
    if (!this._valable(ret, vie)) return { error: 'lien' };
    const p = { id: this.makeId(), ret, vie, n: this.communs(), par: this.me, phase: 'vote', votes: { [this.me]: true }, readys: {}, until: this.now() + ENS.pacte.voteMs, end: null, at: this.now() };
    this.courant = p;
    this.send({ t: 'ens', op: 'p-prop', id: p.id, ret, vie, n: p.n });
    this._emit();
    return p;
  }

  _proposition(m) {
    const prop = unpackProp(m);
    if (!prop || !this.slots.includes(m.from)) return;
    if (this.ledger.pactes().some(([id]) => id === prop.id)) return;
    const c = this.courant;
    if (c?.id === prop.id) return;
    if (OUVERT(c)) {
      // deux propositions en même temps : celle du plus petit emplacement l'emporte
      if (c.par === this.me && c.phase === 'vote' && m.from < this.me) this._finir(false, 'concurrent');
      else return this.send({ t: 'ens', op: 'p-vote', id: prop.id, ok: false, why: 'busy' });
    }
    const p = { id: prop.id, ret: prop.ret, vie: prop.vie, n: prop.n, par: m.from, phase: 'vote', votes: { [m.from]: true }, readys: {}, until: this.now() + ENS.pacte.voteMs, end: null, at: this.now() };
    this.courant = p;
    // (refusé d'office ici : ce n'est pas valable chez moi)
    const nonValable = !this.actif() ? 'off' : this.disponibles() <= 0 ? 'badge' : !this._valable(prop.ret, prop.vie) ? 'lien' : null;
    this._emit();
    if (nonValable) this.voter(p.id, false, nonValable);
  }

  /** Ma réponse. */
  voter(id, ok, why = null) {
    const p = this.courant;
    if (!OUVERT(p) || p.id !== id || p.phase !== 'vote' || p.votes[this.me] !== undefined) return false;
    p.votes[this.me] = !!ok;
    this.send({ t: 'ens', op: 'p-vote', id, ok: !!ok, ...(why ? { why } : {}) });
    this._evaluer();
    this._emit();
    return true;
  }

  _evaluer() {
    const p = this.courant;
    if (!OUVERT(p) || p.par !== this.me) return;
    if (p.phase === 'vote') {
      const non = this.slots.find((s) => p.votes[s] === false);
      if (non) return this._finir(false, p.refus?.[non] || 'refus');
      if (this.slots.every((s) => p.votes[s] === true)) {
        p.phase = 'go';
        p.until = this.now() + ENS.pacte.readyMs;
        this.send({ t: 'ens', op: 'p-go', id: p.id });
        this._relever();
      }
    } else if (p.phase === 'go') {
      if (this.slots.some((s) => p.readys[s] === false)) return this._finir(false, 'ranimer');
      if (this.slots.every((s) => p.readys[s] === true)) this._appliquer();
    }
  }

  /** Je relève mon Pokémon du lien à ramener (s'il y en a un). */
  async _relever() {
    const p = this.courant;
    if (!OUVERT(p)) return;
    const cle = this.liens.cleDe(p.ret, this.me);
    let ok = true;
    if (cle) {
      let res;
      try {
        res = this.mem ? await this.mem.ranimer(cle) : null;
      } catch {
        res = null;
      }
      ok = !!res?.ok;
      // (mon jeu n'est pas libre – combat, menu … – ou le jeu relit mon équipe à cet instant : j'essaie encore tant que le temps n'est pas écoulé)
      if (!ok && (res?.erreur === 'unsafe' || res?.erreur === 'illisible') && this.now() < p.until && OUVERT(p) && this.courant === p) {
        setTimeout(() => this._relever(), 1000);
        return;
      }
    }
    if (!OUVERT(p) || this.courant !== p) return;
    p.readys[this.me] = ok;
    this.send({ t: 'ens', op: 'p-ready', id: p.id, ok });
    this._evaluer();
    this._emit();
  }

  /** Le proposeur : tout est prêt, les deux effets dans le document. */
  _appliquer() {
    const p = this.courant;
    if (!OUVERT(p) || p.phase === 'applique') return;
    p.phase = 'applique';
    this.ledger.ecrirePacte(p.id, { ret: p.ret, vie: p.vie, n: p.n, par: p.par, state: 'applying', at: this.now() });
    this._effets(p.id, p);
    this.ledger.ecrirePacte(p.id, { ret: p.ret, vie: p.vie, n: p.n, par: p.par, state: 'done', at: this.now() });
    this._finir(true, null);
  }

  /** Les deux effets, chacun seulement s'il n'est pas déjà là (idempotent : n'importe qui peut les refaire). */
  _effets(id, r) {
    const z = new Map(this.liens.zones().map((x) => [x.area, x]));
    if (z.get(r.ret)?.morte) this.liens.revivre(r.ret);
    if (z.get(r.vie) && !z.get(r.vie).morte) this.liens.mourir(r.vie, { slot: r.par || this.me, cause: 'pacte', id });
  }

  _finir(ok, why) {
    const p = this.courant;
    if (!OUVERT(p)) return;
    Object.assign(p, { end: ok ? 'done' : 'echec', why: why || null, phase: ok ? 'done' : 'echec', changedAt: this.now() });
    if (p.par === this.me) this.send({ t: 'ens', op: 'p-fin', id: p.id, ok: !!ok, ...(why ? { why } : {}) });
    this._emit('fin');
  }

  // ---- les messages --------------------------------------------------------------------------------------------------
  async receive(m) {
    if (!m || m.t !== 'ens' || typeof m.from !== 'string' || m.from === this.me || !okId(m.id)) return;
    if (!this.actif()) return;
    if (m.op === 'p-prop') return this._proposition(m);
    const p = this.courant;
    if (!OUVERT(p) || p.id !== m.id || !this.slots.includes(m.from)) return;
    if (m.op === 'p-vote') {
      if (p.votes[m.from] !== undefined || typeof m.ok !== 'boolean') return;
      p.votes[m.from] = m.ok;
      if (!m.ok) (p.refus ||= {})[m.from] = okWhy(m.why) || 'refus';
      this._evaluer();
      this._emit();
    } else if (m.op === 'p-go' && m.from === p.par && p.phase === 'vote') {
      p.phase = 'go';
      p.until = this.now() + ENS.pacte.readyMs + 10000;
      this._emit();
      await this._relever();
    } else if (m.op === 'p-ready' && typeof m.ok === 'boolean') {
      if (p.readys[m.from] !== undefined) return;
      p.readys[m.from] = m.ok;
      this._evaluer();
      this._emit();
    } else if (m.op === 'p-fin' && m.from === p.par) {
      Object.assign(p, { end: m.ok ? 'done' : 'echec', why: okWhy(m.why), phase: m.ok ? 'done' : 'echec', changedAt: this.now() });
      this._emit('fin');
    }
  }

  /** Délais et reprise : à appeler deux fois par seconde environ. */
  tick() {
    const now = this.now();
    const p = this.courant;
    if (p?.end) {
      if (now - (p.changedAt || 0) > 15000) (this.courant = null), this._emit();
    } else if (p && now > p.until) {
      if (p.par === this.me) this._finir(false, p.phase === 'vote' ? 'delai' : 'ranimer');
      else if (now > p.until + 5000) {
        // (le proposeur ne dit plus rien)
        Object.assign(p, { end: 'echec', why: 'delai', phase: 'echec', changedAt: now });
        this._emit('fin');
      }
    }
    this.reconcile();
  }

  /** Un pacte « en cours » laissé dans le document (le proposeur s'est arrêté) : on termine ses deux effets. */
  reconcile() {
    for (const [id, r] of this.ledger.pactes()) {
      if (r?.state !== 'applying') continue;
      if (this.courant?.id === id && r.par === this.me && OUVERT(this.courant)) continue; // (en cours chez moi)
      if (this.now() - (r.at || 0) < ENS.pacte.staleMs && r.par !== this.me) continue; // (le proposeur y travaille)
      this._effets(id, r);
      this.ledger.ecrirePacte(id, { ...r, state: 'done', at: this.now() });
    }
  }
}
