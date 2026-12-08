// ============================================================================================================================
//  MODE « ENSEMBLE » – L'IMPLÉMENTATION RÉELLE DE L'ACCÈS MÉMOIRE (le SEUL fichier qui connaisse les adresses de la ROM)
// ============================================================================================================================
// D'après le contrat de zone ROM ↔ SoulDew (version 1) : une zone de 1 Kio en RAM principale, 0x023DFC00 – 0x023DFFFF,
// petit-boutiste ; H = écrit par l'hôte (SoulDew, `__emu.write`), R = écrit par la ROM. La RAM est lue à 10 Hz (le miroir
// de l'émulateur) ; la ROM lit la zone une fois par image. Échange par numéros de séquence : on remplit les données,
// PUIS on augmente `seq` ; l'autre ne lit qu'après avoir vu `seq` changer.
//
// À VÉRIFIER / À BRANCHER quand la ROM existe (voir ci-dessous) :
//   Établi par l'agent ROM (essais DeSmuME) : `seq` d'un bloc au décalage 16 (la ROM ne le lit pas : elle relit tout à
//   chaque image) ; en état 4 (refusé) seq_fait = seq_demande ; 0x3F8 = acquittement de l'hôte ; sprites : liste blanche
//   (`SPRITES_SURS`) ; l'équipe de l'ami ne se modifie que quand l'état vaut 1 (libre). Pas encore vérifié avec melonDS :
//   HORS CONTRAT v1 : `reserverPokemon`, `restituerPokemon`, `ranimer` (l'équipe de l'AMI) : faits ici en modifiant
//        directement l'équipe dans la RAM de la sauvegarde (pointeur 0x02111880 + 0xA0 : capacité, 0xA4 : nombre, 0xA8 :
//        Pokémon, 236 octets chacun, comme shared/data/addresses.json « heartgold_us »), à un moment sûr, avec
//        relecture. NON VÉRIFIÉ sur la ROM : à remplacer par des commandes de la ROM (reperage-rom.md : « retirer
//        l'emplacement k de mon équipe et le garder dans la zone ») si l'écriture directe se montre fragile.
import { MemoireEnsemble } from '/shared/ensemble-mem.mjs';
import { lirePk, pkValide, clePk, appliquerEtatPk, PK_TAILLE } from '/shared/ensemble-pk.mjs';

export const ZONE = 0x023dfc00;
export const MAGIQUE = 0x31534e45; // « ENS1 »
/** Les décalages de la zone (CONTRAT-ZONE.md). */
export const OFF = {
  magique: 0x000, images: 0x004, etat: 0x008, pos: 0x00c, badges: 0x01c, bsys: 0x020, varEnsemble: 0x028,
  coequipiers: 0x030, badgesEquipe: 0x060,
  coequipier3: 0x360, // troisième coéquipier, partie à quatre (contrat v2)
  appel: 0x070, // seq_demande u32 (H), seq_fait u32 (R), état u8, emplacement u8, mode u8
  preteEnvoi: 0x080, // 236 (H)
  misDeCote: 0x16c, // 236 (R)
  preteFin: 0x258, // 236 (R)
  retour: 0x344, // PV u16, PV max u16, statut u32, PP × 4, K.O. u8
  acquittement: 0x3f8, // (hôte) : le numéro de demande dont le retour a été lu
};
/** Un bloc de coéquipier : 24 octets. */
export const BLOC = { taille: 24, actif: 0, sprite: 2, carte: 4, x: 6, z: 8, y: 10, direction: 12, seq: 16  };
/** Le nombre de coéquipiers que la ROM affiche : parties de 2 à 4 joueurs. */
export const COEQUIPIERS = 3;
/** Le décalage du bloc du coéquipier i (0, 1 : à la suite en 0x030 ; 2 : en 0x360). */
export const adresseBloc = (i) => (i < 2 ? OFF.coequipiers + i * BLOC.taille : OFF.coequipier3);
/** L'état de la ROM (0x008). */
export const ETAT = { horsCarte: 0, libre: 1, script: 2, menu: 3, sauvage: 4, dresseur: 5 };

/** Les emplacements de l'équipe dans la sauvegarde en RAM (hors contrat). */
export const EQUIPE = { pointeur: 0x02111880, capacite: 0xa0, nombre: 0xa4, premier: 0xa8 };

/**
 * Les sprites de terrain que la ROM accepte pour un coéquipier (LISEZMOI de la ROM : un numéro absent de la table du jeu,
 * ex. 27, BLOQUE le jeu ; changer de sprite des dizaines de fois sur une carte le sature aussi). Liste blanche de sprites
 * de dresseurs vérifiés (constants/sprites.h de pokeheartgold, bits de `sprites_ok` de la ROM) : garçons 3-5, filles 6-8,
 * hommes 9-11, femmes 12-14.
 */
export const SPRITES_SURS = [3, 6, 9, 12, 4, 7, 10, 13, 5, 8, 11, 14];
const SLOTS = ['p1', 'p2', 'p3', 'p4'];
/** Le sprite d'un coéquipier : choisi une fois par joueur d'après son emplacement (distinct d'un joueur à l'autre), jamais changé. */
export const spriteDe = (slot) => {
  const i = SLOTS.indexOf(slot);
  return SPRITES_SURS[(i < 0 ? 0 : i) % SPRITES_SURS.length];
};

/**
 * L'émulateur vit dans un iframe : ses `read` rendent des Uint8Array d'AUTRE royaume (realm) que ceux de cette page, et
 * `x instanceof Uint8Array` y est faux. On recopie tout ce qu'il rend dans un tableau d'ici (trouvé en vrai : l'équipe
 * de l'ami était toujours « illisible », donc rien ne pouvait être prêté).
 */
const local = (b) => (b ? Uint8Array.from(b) : null);
const u8 = (b, o) => b[o];
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const en16 = (v) => Uint8Array.of(v & 0xff, (v >> 8) & 0xff);
const en32 = (v) => Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

/**
 * La mémoire du mode, branchée sur l'émulateur intégré. `emu` : `window.__emu` de la page du jeu, ou une fonction qui le rend (read, write,
 * writeChecked, fresh, ready, paused, frames ; web/lib/nativeplayer.mjs).
 */
export class MemoireRom extends MemoireEnsemble {
  constructor(emu) {
    super();
    this.source = emu; // l'émulateur, ou une fonction qui le rend (la page du jeu peut se charger après)
    this.seqBloc = [0, 0, 0]; // les `seq` des trois blocs de coéquipiers (nous les écrivons)
    this.dernier = { images: null, at: 0 };
  }

  get emu() {
    return typeof this.source === 'function' ? this.source() : this.source;
  }

  // ---- lecture / écriture brutes ----------------------------------------------------------------------------------------
  _lire(off, n) {
    return this.emu?.ready ? local(this.emu.read?.(ZONE + off, n)) : null;
  }
  async _ecrire(off, octets) {
    try {
      return !!(await this.emu.writeChecked(ZONE + off, octets));
    } catch {
      return false;
    }
  }
  /** Ce que la ROM dit : l'état (0–5) ou null (zone illisible). */
  etat() {
    const b = this._lire(OFF.etat, 4);
    return b ? u32(b, 0) : null;
  }

  // ---- le mode ----------------------------------------------------------------------------------------------------------
  /** Variable 0x405F = 1 (champ 0x028) ET le nombre magique est en place (l'hôte l'a écrit). */
  actif() {
    const b = this._lire(0, 0x2c);
    return !!b && u32(b, OFF.magique) === MAGIQUE && u32(b, OFF.varEnsemble) === 1;
  }
  hoteEnPlace() {
    const b = this._lire(OFF.magique, 4);
    return !b || u32(b, 0) === MAGIQUE; // (zone illisible : le jeu n'est pas prêt, rien à faire)
  }
  async annoncerHote() {
    const ok = await this._ecrire(OFF.magique, en32(MAGIQUE));
    return ok ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }

  // ---- ce que la ROM dit de moi ----------------------------------------------------------------------------------------
  lirePosition() {
    const b = this._lire(0, 0x20);
    if (!b || u32(b, OFF.etat) === ETAT.horsCarte) return null;
    return { carte: u16(b, OFF.pos), x: u16(b, OFF.pos + 2), z: u16(b, OFF.pos + 4), y: u16(b, OFF.pos + 6), direction: u8(b, OFF.pos + 8) & 7, avatar: u8(b, OFF.pos + 9), sexe: Math.min(2, u8(b, OFF.pos + 10)) };
  }
  lireBadges() {
    const b = this._lire(OFF.badges, 4);
    return b ? { johto: u8(b, 0), kanto: u8(b, 1), ligue: u8(b, 2) & 1 } : null;
  }
  enCombat() {
    const e = this.etat();
    return e === ETAT.sauvage || e === ETAT.dresseur;
  }
  enCombatDresseur() {
    return this.etat() === ETAT.dresseur;
  }
  momentSur() {
    return this.etat() === ETAT.libre;
  }

  // ---- les coéquipiers ----------------------------------------------------------------------------------------------------
  async ecrireCoequipiers(liste) {
    let tout = true;
    for (let i = 0; i < COEQUIPIERS; i++) {
      const c = liste[i] || { actif: false };
      const b = new Uint8Array(BLOC.taille);
      b[BLOC.actif] = c.actif ? 1 : 0;
      b.set(en16(SPRITES_SURS.includes(c.sprite) ? c.sprite : spriteDe(c.slot)), BLOC.sprite);
      b.set(en16(c.carte | 0), BLOC.carte);
      b.set(en16(c.x | 0), BLOC.x);
      b.set(en16(c.z | 0), BLOC.z);
      b.set(en16(c.y | 0), BLOC.y);
      b[BLOC.direction] = c.direction & 7;
      this.seqBloc[i] = (this.seqBloc[i] + 1) >>> 0;
      b.set(en32(this.seqBloc[i]), BLOC.seq); // (les données puis `seq`, dans la même écriture : la ROM voit le tout entre deux images)
      tout = (await this._ecrire(adresseBloc(i), b)) && tout;
    }
    return tout ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }
  async ecrireBadgesEquipe({ johto, kanto, ligue }) {
    const ok = await this._ecrire(OFF.badgesEquipe, Uint8Array.of(johto & 0xff, kanto & 0xff, ligue ? 1 : 0, 0));
    return ok ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }

  // ---- l'appelant : le Pokémon prêté ------------------------------------------------------------------------------------
  async deposerPokemonPrete(pk) {
    if (!pkValide(pk)) return { ok: false, erreur: 'pk' };
    if (!this.enCombatDresseur()) return { ok: false, erreur: 'pasdresseur' };
    if (!(await this._ecrire(OFF.preteEnvoi, pk))) return { ok: false, erreur: 'ecriture' };
    const a = this._lire(OFF.appel, 4);
    if (!a) return { ok: false, erreur: 'illisible' };
    const seq = (u32(a, 0) + 1) >>> 0 || 1;
    // (le Pokémon d'abord, le numéro ensuite : la ROM ne lit le Pokémon qu'après avoir vu le numéro changer)
    if (!(await this._ecrire(OFF.appel, en32(seq)))) return { ok: false, erreur: 'ecriture' };
    return { ok: true };
  }
  lireRetourPret() {
    const b = this._lire(OFF.appel, 12);
    const ack = this._lire(OFF.acquittement, 4);
    if (!b || !ack) return null;
    const demande = u32(b, 0);
    const fait = u32(b, 4);
    const etat = u8(b, 8);
    if (!demande || u32(ack, 0) === demande) return null; // rien demandé, ou déjà lu
    const base = { emplacement: u8(b, 9), mode: u8(b, 10), ko: false, pv: 0, pvMax: 0, statut: 0, pp: [0, 0, 0, 0] };
    // (la ROM met seq_fait = seq_demande en fin de combat ET en refus : un état 3 ou 4 dont seq_fait n'est pas la demande
    // en cours est celui du prêt d'avant, lu avant que la ROM ait vu le nouveau numéro)
    if ((etat === 3 || etat === 4) && fait !== demande) return { ...base, etat: 'attente' };
    if (etat === 4) return { ...base, etat: 'refuse' };
    if (etat === 3) {
      const r = this._lire(OFF.retour, 16);
      if (!r) return null;
      return { ...base, etat: 'fini', pv: u16(r, 0), pvMax: u16(r, 2), statut: u32(r, 4), pp: [r[8], r[9], r[10], r[11]], ko: r[12] === 1 };
    }
    return { ...base, etat: etat === 2 ? 'entre' : 'attente' };
  }
  async acquitterRetourPret() {
    const b = this._lire(OFF.appel, 4);
    if (!b) return { ok: false, erreur: 'illisible' };
    return (await this._ecrire(OFF.acquittement, en32(u32(b, 0)))) ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }

  // ---- l'équipe (lecture : mon équipe ; écriture : hors contrat) ----------------------------------------------------
  _base() {
    const p = this.emu?.ready ? local(this.emu.read?.(EQUIPE.pointeur, 4)) : null;
    const base = p ? u32(p, 0) : 0;
    return base >= 0x02000000 && base < 0x02400000 ? base : 0;
  }
  _equipeBrute() {
    const base = this._base();
    if (!base) return null;
    const n = local(this.emu.read(base + EQUIPE.nombre, 4));
    const nb = n ? u32(n, 0) : 0;
    if (nb < 0 || nb > 6) return null;
    const out = [];
    for (let i = 0; i < nb; i++) {
      const pk = local(this.emu.read(base + EQUIPE.premier + i * PK_TAILLE, PK_TAILLE));
      if (!pk || !pkValide(pk)) return null; // (la structure bouge : on ne touche à rien)
      out.push(pk);
    }
    return { base, pks: out };
  }
  lireEquipe() {
    const e = this._equipeBrute();
    if (!e) return [];
    return e.pks.map((pk, index) => {
      const l = lirePk(pk);
      return { index, cle: l.cle, espece: l.espece, niveau: l.niveau, pv: l.pv, pvMax: l.pvMax, ko: l.ko, oeuf: l.oeuf, surnom: '', pk };
    });
  }
  /** Écrit l'équipe entière (nombre, puis les Pokémon) et relit : ok seulement si la RAM la montre telle quelle. */
  async _poserEquipe(base, pks) {
    const bloc = new Uint8Array(6 * PK_TAILLE);
    pks.forEach((pk, i) => bloc.set(pk, i * PK_TAILLE));
    const avant = local(this.emu.read(base + EQUIPE.premier, 6 * PK_TAILLE));
    const nbAvant = local(this.emu.read(base + EQUIPE.nombre, 4));
    const ok = (await this.emu.writeChecked(base + EQUIPE.premier, bloc)) && (await this.emu.writeChecked(base + EQUIPE.nombre, en32(pks.length)));
    const relu = ok && (await this.emu.fresh()) ? this._equipeBrute() : null;
    if (relu && relu.pks.length === pks.length && relu.pks.every((p, i) => p.every((v, j) => v === pks[i][j]))) return true;
    // (ça n'a pas pris : on remet ce qu'il y avait)
    if (avant && nbAvant) {
      await this.emu.writeChecked(base + EQUIPE.premier, avant);
      await this.emu.writeChecked(base + EQUIPE.nombre, nbAvant);
    }
    return false;
  }
  async reserverPokemon(index) {
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    const e = this._equipeBrute();
    if (!e || index < 0 || index >= e.pks.length || e.pks.length < 2) return { ok: false, erreur: 'absent' };
    const pk = e.pks[index].slice();
    const reste = e.pks.filter((_, i) => i !== index);
    return (await this._poserEquipe(e.base, reste)) ? { ok: true, pk } : { ok: false, erreur: 'ecriture' };
  }
  async restituerPokemon(pk) {
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    const e = this._equipeBrute();
    if (!e) return { ok: false, erreur: 'illisible' };
    if (e.pks.length >= 6) return { ok: false, erreur: 'pleine' };
    if (e.pks.some((p) => clePk(p) === clePk(pk))) return { ok: true }; // (déjà là : une restitution rejouée)
    return (await this._poserEquipe(e.base, [...e.pks, pk])) ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }
  async ranimer(cle) {
    const e = this._equipeBrute();
    if (!e) return { ok: false, erreur: 'illisible' };
    const i = e.pks.findIndex((p) => clePk(p) === cle);
    if (i < 0) return { ok: true }; // (dans le PC : un Pokémon de boîte n'a pas de PV, il en a tous en revenant)
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    const l = lirePk(e.pks[i]);
    const pks = e.pks.slice();
    pks[i] = appliquerEtatPk(pks[i], { pv: l.pvMax, statut: 0 });
    return (await this._poserEquipe(e.base, pks)) ? { ok: true } : { ok: false, erreur: 'ecriture' };
  }
}

/** La mémoire du mode pour la page du jeu `emu` (window.__emu), ou null s'il n'y en a pas. */
export const creerMemoireRom = (emu) => (typeof emu === 'function' || (emu?.read && emu?.writeChecked) ? new MemoireRom(emu) : null);
