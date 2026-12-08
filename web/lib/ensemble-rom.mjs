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
import { lirePk, pkValide, clePk, appliquerEtatPk, PK_TAILLE, PK } from '/shared/ensemble-pk.mjs';
import { decryptPK4, encryptPK4 } from '/shared/gen4save.mjs';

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

/** Les emplacements de l'équipe dans la sauvegarde en RAM (hors contrat). `aprijus` : 6 × 5 octets (modificateurs d'Aprijus, ils suivent les Pokémon). */
export const EQUIPE = { pointeur: 0x02111880, capacite: 0xa0, nombre: 0xa4, premier: 0xa8, aprijus: 0x630, aprijusTaille: 5 };

/**
 * Le PC en RAM (hors contrat ; mesuré : notes/reperage-pc.md). HeartGold Generations+ (hg-engine EXPAND_PC_BOXES) a 30 boîtes de
 * 0x1000 octets (30 cases de 136 octets + 16 de remplissage), à `debut` depuis la SaveData, puis le numéro de la boîte ouverte,
 * les drapeaux « boîte modifiée » (le jeu n'écrit que ces boîtes en sauvegardant), les noms.
 */
export const PC = { debut: 0x10010, boites: 30, cases: 30, tailleBoite: 0x1000, pk: 136, ouverte: 30 * 0x1000, drapeaux: 30 * 0x1000 + 4 };
/** Une case de boîte vide telle que le jeu la fabrique : des zéros chiffrés (mesuré : identique à la RAM de la ROM). */
const CASE_VIDE = encryptPK4(new Uint8Array(PC.pk));
/** La boîte où l'on range les morts (la 18e, comme `moveToGraveyard`), puis les précédentes. */
export const BOITE_MORTS = 17;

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
  /** L'équipe telle que la RAM la montre : { base, pks, extras } ; null si la structure bouge (un Pokémon à moitié chiffré : voir l'en-tête). */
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
    const ex = local(this.emu.read(base + EQUIPE.aprijus, 6 * EQUIPE.aprijusTaille));
    if (!ex) return null;
    const extras = Array.from({ length: 6 }, (_, i) => ex.slice(i * EQUIPE.aprijusTaille, (i + 1) * EQUIPE.aprijusTaille));
    return { base, pks: out, extras };
  }
  lireEquipe() {
    const e = this._equipeBrute();
    const now = Date.now();
    if (!e) {
      // (une lecture ratée : le jeu relit chaque Pokémon à chaque image ; la dernière lecture juste, si elle est toute fraîche)
      return this.derniere && now - this.derniere.at < 3000 ? this.derniere.liste : [];
    }
    const liste = e.pks.map((pk, index) => {
      const l = lirePk(pk);
      return { index, cle: l.cle, espece: l.espece, niveau: l.niveau, pv: l.pv, pvMax: l.pvMax, ko: l.ko, oeuf: l.oeuf, surnom: '', pk };
    });
    this.derniere = { at: now, liste };
    return liste;
  }

  /** Une seule écriture dans l'équipe ou le PC à la fois. */
  _enFile(fn) {
    const suite = (this.verrou || Promise.resolve()).then(fn, fn);
    this.verrou = suite.catch(() => {});
    return suite;
  }
  /** L'émulateur sait-il avancer d'une image puis s'arrêter (`step`) ? Sans lui, aucune écriture sûre dans l'équipe. */
  ecritureSure() {
    const e = this.emu;
    return !!e && typeof e.step === 'function' && typeof e.resume === 'function';
  }
  /**
   * Fait `fn(e, { sur })` sur une image où TOUTE l'équipe se lit juste, l'émulateur arrêté pendant les écritures (voir
   * l'en-tête : le jeu relit les Pokémon à chaque image, un octet écrit pendant qu'il en rechiffre un l'abîme pour de bon).
   * `fn` rend { ok, … } ; `exige` : refuse sans pas à pas. Le jeu est relancé à la fin (sauf si le joueur l'avait arrêté).
   */
  async _surUnInstantSur(fn, { exige = false } = {}) {
    const emu = this.emu;
    if (!emu?.ready) return { ok: false, erreur: 'illisible' };
    if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
    if (!this.ecritureSure()) {
      if (exige) return { ok: false, erreur: 'pasdepause' };
      const e = this._equipeBrute();
      return e ? fn(e, { sur: false }) : { ok: false, erreur: 'illisible' };
    }
    // (un lecteur qui n'est pas en train de jouer – lien de deux consoles, fin de partie – ne rend pas la RAM : on ne lui demande pas d'avancer)
    if (!(await emu.fresh())) return { ok: false, erreur: 'illisible' };
    const etaitEnPause = !!emu.paused?.();
    try {
      for (let i = 0; i < 12; i++) {
        if (i > 0 || !etaitEnPause) { // (le joueur a arrêté le jeu : on essaie d'abord l'image où il s'est arrêté, sans en faire tourner une)
          const image = await emu.step(1); // (une image, puis pause : la RAM est celle de cette image)
          if (image === null || image === undefined) return { ok: false, erreur: 'illisible' };
        }
        if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
        const e = this._equipeBrute();
        if (e) return await fn(e, { sur: true });
      }
      return { ok: false, erreur: 'illisible' };
    } finally {
      if (!etaitEnPause) emu.resume();
    }
  }
  async _ecrire32(adresse, v) {
    return !!(await this.emu.writeChecked(adresse, en32(v)));
  }
  _lireBrut(base) {
    const mons = local(this.emu.read(base + EQUIPE.premier, 6 * PK_TAILLE));
    const nombre = local(this.emu.read(base + EQUIPE.nombre, 4));
    const aprijus = local(this.emu.read(base + EQUIPE.aprijus, 6 * EQUIPE.aprijusTaille));
    return mons && nombre && aprijus ? { mons, nombre, aprijus } : null;
  }
  /**
   * Écrit l'équipe entière (les Pokémon qui changent, leurs modificateurs d'Aprijus, puis le nombre) et relit : ok seulement si la RAM
   * la montre telle quelle. Si ça n'a pas pris, on remet ce qu'il y avait. `pks` : de 0 à 6 structures ; `extras` : leurs 5 octets.
   */
  async _poserEquipe(base, pks, extras = null) {
    const avant = this._lireBrut(base);
    const voulu = new Uint8Array(6 * PK_TAILLE);
    pks.forEach((pk, i) => voulu.set(pk, i * PK_TAILLE));
    const ex = new Uint8Array(6 * EQUIPE.aprijusTaille);
    (extras || pks.map(() => null)).forEach((x, i) => { if (x && i < 6) ex.set(x.subarray(0, EQUIPE.aprijusTaille), i * EQUIPE.aprijusTaille); });
    if (!avant) return false;
    const poser = async (bloc, nombre, aprijus) => {
      let ok = true;
      const decroit = nombre < u32(avant.nombre, 0);
      if (decroit) ok = (await this._ecrire32(base + EQUIPE.nombre, nombre)) && ok; // (moins de Pokémon : le nombre d'abord)
      for (let i = 0; i < 6; i++) {
        const a = bloc.subarray(i * PK_TAILLE, (i + 1) * PK_TAILLE);
        const b = this._lireBrut(base)?.mons.subarray(i * PK_TAILLE, (i + 1) * PK_TAILLE);
        if (!b || !a.every((v, j) => v === b[j])) ok = (await this.emu.writeChecked(base + EQUIPE.premier + i * PK_TAILLE, a)) && ok; // (seulement ce qui change)
      }
      const cur = this._lireBrut(base);
      if (!cur || !aprijus.every((v, j) => v === cur.aprijus[j])) ok = (await this.emu.writeChecked(base + EQUIPE.aprijus, aprijus)) && ok;
      if (!decroit) ok = (await this._ecrire32(base + EQUIPE.nombre, nombre)) && ok;
      return ok;
    };
    const relire = async () => {
      for (let i = 0; i < 6; i++) {
        if (!(await this.emu.fresh())) return null;
        const r = this._equipeBrute();
        if (r) return r;
      }
      return null;
    };
    const identique = (r, bloc, nombre, aprijus) => !!r && r.pks.length === nombre
      && r.pks.every((p, i) => p.every((v, j) => v === bloc[i * PK_TAILLE + j]))
      && r.extras.every((x, i) => x.every((v, j) => v === aprijus[i * EQUIPE.aprijusTaille + j]));
    const ok = await poser(voulu, pks.length, ex);
    if (ok && identique(await relire(), voulu, pks.length, ex)) return true;
    // (ça n'a pas pris : on remet ce qu'il y avait)
    await poser(avant.mons, u32(avant.nombre, 0), avant.aprijus);
    return false;
  }
  async reserverPokemon(index) {
    return this._enFile(async () => {
      if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
      return this._surUnInstantSur(async (e) => {
        if (index < 0 || index >= e.pks.length || e.pks.length < 2) return { ok: false, erreur: 'absent' };
        const pk = e.pks[index].slice();
        const garde = e.pks.map((_, i) => i).filter((i) => i !== index);
        return (await this._poserEquipe(e.base, garde.map((i) => e.pks[i]), garde.map((i) => e.extras[i]))) ? { ok: true, pk } : { ok: false, erreur: 'ecriture' };
      });
    });
  }
  async restituerPokemon(pk) {
    return this._enFile(async () => {
      if (!this.momentSur()) return { ok: false, erreur: 'unsafe' };
      return this._surUnInstantSur(async (e) => {
        if (e.pks.length >= 6) return { ok: false, erreur: 'pleine' };
        if (e.pks.some((p) => clePk(p) === clePk(pk))) return { ok: true }; // (déjà là : une restitution rejouée)
        return (await this._poserEquipe(e.base, [...e.pks, pk], [...e.extras.slice(0, e.pks.length), null])) ? { ok: true } : { ok: false, erreur: 'ecriture' };
      });
    });
  }

  // ---- le PC (hors contrat) ----------------------------------------------------------------------------------------------
  /** Une case de boîte : 'vide', 'abime' (somme de contrôle fausse : on n'y touche pas) ou le Pokémon. */
  _case(raw) {
    if (raw.every((b) => b === 0)) return { type: 'vide' };
    const { data, checksumOk } = decryptPK4(raw);
    if (!checksumOk) return { type: 'abime' };
    const espece = u16(data, PK.espece);
    if (!espece) return { type: 'vide' }; // (des zéros chiffrés : une case vide, comme le jeu les fabrique)
    return { type: 'pk', espece, cle: `${u32(data, PK.pid).toString(16).padStart(8, '0')}-${u16(data, PK.tid)}-${u16(data, PK.sid)}`, exp: u32(data, 0x10) };
  }
  /** Le PC tel que la RAM le montre : { base, drapeaux, libres(boite), trouver(cle) } ; null si ce n'en est pas un (une structure qui ne se lit pas). */
  _pcBrut() {
    const base = this._base();
    if (!base) return null;
    const raw = local(this.emu.read(base + PC.debut, PC.boites * PC.tailleBoite + 8));
    if (!raw) return null;
    const ouverte = u32(raw, PC.ouverte);
    const drapeaux = u32(raw, PC.drapeaux);
    if (ouverte >= PC.boites || drapeaux >>> PC.boites) return null;
    const cases = [];
    let abimes = 0;
    for (let b = 0; b < PC.boites; b++) {
      for (let c = 0; c < PC.cases; c++) {
        const off = b * PC.tailleBoite + c * PC.pk;
        const brut = raw.subarray(off, off + PC.pk);
        const x = this._case(brut);
        if (x.type === 'abime') abimes++;
        cases.push({ boite: b, case: c, ...x, brut: brut.slice() });
      }
    }
    if (abimes * 10 > PC.boites * PC.cases) return null; // (trop de cases illisibles : ce n'est pas le PC)
    return {
      base, drapeaux, cases,
      /** Les cases libres en partant de `boite` et en reculant (comme moveToGraveyard). */
      libres: (boite) => cases.filter((x) => x.type === 'vide' && x.boite <= boite).sort((a, b) => b.boite - a.boite || a.case - b.case),
      trouver: (cle) => cases.find((x) => x.type === 'pk' && x.cle === cle) || null,
    };
  }
  _adresseCase(base, boite, c) {
    return base + PC.debut + boite * PC.tailleBoite + c * PC.pk;
  }
  /** Où est ce Pokémon dans le PC ? { boite, case } (boîte de 0 à 29) ou null. */
  trouverAuPc(cle) {
    const pc = this._pcBrut();
    const x = pc?.trouver(cle);
    return x ? { boite: x.boite, case: x.case } : null;
  }
  async _relirePc() {
    for (let i = 0; i < 6; i++) {
      if (!(await this.emu.fresh())) return null;
      const r = this._pcBrut();
      if (r) return r;
    }
    return null;
  }
  /**
   * Range des Pokémon de l'équipe (clés « pid-tid-sid ») dans le PC : la boîte `boite` (la 18e : 17) puis les précédentes, la case
   * libre la plus proche. À l'état libre seulement, jamais le dernier Pokémon de l'équipe (le premier de ceux demandés reste),
   * rien n'est modifié si les boîtes sont pleines ou si une écriture ne prend pas. Rend { ok, ranges: [{ cle, espece, niveau,
   * boite, case, pk }], gardes: [cle], boite } (`pk` : la copie d'origine de 236 octets, pour le retour : le PC n'en garde que 136).
   */
  async rangerAuPc(cles, { boite = BOITE_MORTS } = {}) {
    return this._enFile(() => this._surUnInstantSur(async (e) => {
      const veut = new Set(cles);
      let idx = e.pks.map((pk, i) => [i, clePk(pk)]).filter(([, k]) => veut.has(k)).map(([i]) => i);
      if (!idx.length) return { ok: false, erreur: 'absent' };
      const gardes = [];
      if (idx.length >= e.pks.length) {
        gardes.push(clePk(e.pks[idx[0]])); // (jamais le dernier Pokémon de l'équipe : le premier reste)
        idx = idx.slice(1);
      }
      if (!idx.length) return { ok: false, erreur: 'dernier', gardes };
      const pc = this._pcBrut();
      if (!pc) return { ok: false, erreur: 'illisible' };
      const libres = pc.libres(boite);
      if (libres.length < idx.length) return { ok: false, erreur: 'pleine', gardes };
      const pris = idx.map((i, k) => ({ i, ...libres[k] }));
      const garde = e.pks.map((_, i) => i).filter((i) => !idx.includes(i));
      const annuler = async () => {
        for (const x of pris) await this.emu.writeChecked(this._adresseCase(pc.base, x.boite, x.case), CASE_VIDE);
        await this._ecrire32(pc.base + PC.debut + PC.drapeaux, pc.drapeaux);
      };
      // 1. le PC (le jeu n'y touche pas pendant qu'on marche : on écrit d'abord ici)
      let ok = true;
      for (const x of pris) {
        const boiteMon = e.pks[x.i].slice(0, PC.pk);
        boiteMon[4] = 0; boiteMon[5] = 0; // (les drapeaux de verrou : à zéro, comme moveToGraveyard)
        ok = (await this.emu.writeChecked(this._adresseCase(pc.base, x.boite, x.case), boiteMon)) && ok;
      }
      const drapeaux = pris.reduce((f, x) => f | (1 << x.boite), pc.drapeaux) >>> 0; // (le jeu n'écrit que les boîtes marquées modifiées)
      if (ok && drapeaux !== pc.drapeaux) ok = await this._ecrire32(pc.base + PC.debut + PC.drapeaux, drapeaux);
      const relu = ok ? await this._relirePc() : null;
      if (!relu || !pris.every((x) => relu.cases.find((c) => c.boite === x.boite && c.case === x.case)?.cle === clePk(e.pks[x.i])) || relu.drapeaux !== drapeaux) {
        await annuler();
        return { ok: false, erreur: 'ecriture', gardes };
      }
      // 2. l'équipe
      if (!(await this._poserEquipe(e.base, garde.map((i) => e.pks[i]), garde.map((i) => e.extras[i])))) {
        await annuler();
        return { ok: false, erreur: 'ecriture', gardes };
      }
      const ranges = pris.map((x) => {
        const l = lirePk(e.pks[x.i]);
        return { cle: l.cle, espece: l.espece, niveau: l.niveau, boite: x.boite, case: x.case, pk: e.pks[x.i].slice() };
      });
      return { ok: true, ranges, gardes, boite };
    }, { exige: true }));
  }
  /**
   * Reprend dans l'équipe un Pokémon rangé au PC : sa structure de boîte (136 octets) du PC, la fin de la structure d'équipe de la copie
   * d'origine `copie` (niveau, statistiques : le PC ne les garde pas), soigné. Rend { ok, boite, case } ou { ok: false, erreur }
   * (absent : pas au PC ; pleine : l'équipe a 6 Pokémon ; sansCopie : pas de copie d'origine, ou le Pokémon a changé).
   */
  async sortirDuPc(cle, { copie = null } = {}) {
    return this._enFile(() => this._surUnInstantSur((e) => this._sortirDuPcDans(e, cle, copie), { exige: true }));
  }
  /** Le corps de `sortirDuPc`, sur une image déjà choisie (`e` : l'équipe lue juste, l'émulateur arrêté). */
  async _sortirDuPcDans(e, cle, copie) {
    const pc = this._pcBrut();
    if (!pc) return { ok: false, erreur: 'illisible' };
    const x = pc.trouver(cle);
    if (!x) return { ok: false, erreur: 'absent' };
    if (e.pks.length >= 6) return { ok: false, erreur: 'pleine' };
    if (!pkValide(copie)) return { ok: false, erreur: 'sansCopie' };
    const avant = decryptPK4(copie).data;
    if (!(u32(avant, PK.pid) === u32(decryptPK4(x.brut).data, PK.pid) && u32(avant, 0x10) === x.exp && u16(avant, PK.espece) === x.espece)) return { ok: false, erreur: 'sansCopie' };
    const complet = new Uint8Array(PK_TAILLE);
    complet.set(x.brut);
    complet.set(copie.subarray(PC.pk), PC.pk);
    const mon = appliquerEtatPk(complet, { pv: u16(avant, PK.pvMax), statut: 0 }); // (le PC soigne : il en a tous en revenant)
    if (clePk(mon) !== cle) return { ok: false, erreur: 'sansCopie' };
    const drapeaux = (pc.drapeaux | (1 << x.boite)) >>> 0;
    const annuler = async () => {
      await this.emu.writeChecked(this._adresseCase(pc.base, x.boite, x.case), x.brut);
      await this._ecrire32(pc.base + PC.debut + PC.drapeaux, pc.drapeaux);
    };
    if (!(await this._poserEquipe(e.base, [...e.pks, mon], [...e.extras.slice(0, e.pks.length), null]))) return { ok: false, erreur: 'ecriture' };
    let ok = await this.emu.writeChecked(this._adresseCase(pc.base, x.boite, x.case), CASE_VIDE);
    if (ok && drapeaux !== pc.drapeaux) ok = await this._ecrire32(pc.base + PC.debut + PC.drapeaux, drapeaux);
    const relu = ok ? await this._relirePc() : null;
    if (!relu || relu.trouver(cle) || relu.drapeaux !== drapeaux) {
      await annuler();
      await this._poserEquipe(e.base, e.pks, e.extras.slice(0, e.pks.length)); // (le Pokémon ne doit pas exister deux fois)
      return { ok: false, erreur: 'ecriture' };
    }
    return { ok: true, boite: x.boite, case: x.case };
  }
  /**
   * Relève le Pokémon `cle` : dans l'équipe, PV pleins et altération ôtée ; au PC, il revient dans l'équipe s'il y a de la place et si
   * le jeu est libre (`copie` : sa copie d'origine), sinon il y reste (le PC le soigne quand on le reprend). Rend toujours ok sauf
   * si le jeu ne se laisse pas écrire ; `revenu` : il est dans l'équipe (`dePc` : il en sort du PC) ; `auPc` : il est resté au PC (`boite`, de 0 à 29).
   */
  async ranimer(cle, { copie = null } = {}) {
    return this._enFile(async () => {
      if (!this.momentSur()) {
        const e = this._equipeBrute();
        if (e && !e.pks.some((p) => clePk(p) === cle)) return { ok: true, auPc: this.trouverAuPc(cle) !== null, boite: this.trouverAuPc(cle)?.boite }; // (pas dans l'équipe : rien à relever ici)
        return { ok: false, erreur: 'unsafe' };
      }
      return this._surUnInstantSur(async (e) => {
        const i = e.pks.findIndex((p) => clePk(p) === cle);
        if (i < 0) {
          const place = this.trouverAuPc(cle);
          if (!place) return { ok: true }; // (ni dans l'équipe ni au PC : chez un ami, ou rien à faire)
          if (!copie || e.pks.length >= 6 || !this.ecritureSure()) return { ok: true, auPc: true, boite: place.boite };
          const r = await this._sortirDuPcDans(e, cle, copie);
          return r.ok ? { ok: true, revenu: true, dePc: true, boite: place.boite } : { ok: true, auPc: true, boite: place.boite, raison: r.erreur };
        }
        const l = lirePk(e.pks[i]);
        const pks = e.pks.slice();
        pks[i] = appliquerEtatPk(pks[i], { pv: l.pvMax, statut: 0 });
        return (await this._poserEquipe(e.base, pks, e.extras.slice(0, pks.length))) ? { ok: true, revenu: true } : { ok: false, erreur: 'ecriture' };
      });
    });
  }
}

/** La mémoire du mode pour la page du jeu `emu` (window.__emu), ou null s'il n'y en a pas. */
export const creerMemoireRom = (emu) => (typeof emu === 'function' || (emu?.read && emu?.writeChecked) ? new MemoireRom(emu) : null);
