// Mode « Ensemble » : outils sur la structure de 236 octets d'un Pokémon d'équipe de HeartGold (chiffrée, telle que
// la ROM et la RAM de l'équipe la gardent). Sans navigateur : les tests les utilisent tels quels.
//
// Servent à l'Appel à un ami : le Pokémon prêté part chez l'appelant en octets, et, à son retour, l'ami n'en reprend que
// les PV, les PP et l'altération (jamais l'expérience, jamais un objet, jamais un niveau) : `appliquerEtatPk` les pose
// sur la copie d'origine que l'ami avait gardée.
import { decryptPK4, encryptPK4 } from './gen4save.mjs';

export const PK_TAILLE = 236;
/** Positions dans la structure déchiffrée (PKHeX, PK4 d'équipe). */
export const PK = { pid: 0x00, espece: 0x08, tid: 0x0c, sid: 0x0e, pp: 0x30, iv: 0x38, surnom: 0x48, statut: 0x88, niveau: 0x8c, pv: 0x8e, pvMax: 0x90 };

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const w16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };
const w32 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >>> 8) & 0xff; b[o + 2] = (v >>> 16) & 0xff; b[o + 3] = (v >>> 24) & 0xff; };

/** Les octets sont-ils bien une structure d'équipe (236 octets, somme de contrôle juste) ? */
export function pkValide(pk) {
  // (ArrayBuffer.isView : un tableau venu d'un iframe, comme ceux de l'émulateur, n'est pas `instanceof Uint8Array` ici)
  return ArrayBuffer.isView(pk) && pk.length === PK_TAILLE && decryptPK4(pk).checksumOk;
}

/**
 * La fin de la structure d'équipe (état, niveau, PV, statistiques : 100 octets chiffrés avec la personnalité) n'a PAS de somme de contrôle,
 * et le jeu la déchiffre sur place (comme le reste) chaque fois qu'il relit le Pokémon : à une image donnée, elle peut être déjà en clair
 * alors que la somme de contrôle du début se lit encore juste. Déchiffrée une fois de trop, elle donne des nombres au hasard : niveau, PV et
 * statistiques ne sont plus plausibles (une chance sur un milliard qu'ils le restent). Mesuré dans l'hôte natif : sans ce contrôle, un
 * Pokémon déplacé à cet instant gardait un niveau 116 et 40 648 PV.
 */
export function pkQueueJuste(pk) {
  if (!ArrayBuffer.isView(pk) || pk.length !== PK_TAILLE) return false;
  const { data } = decryptPK4(pk);
  const niveau = data[PK.niveau];
  const pv = u16(data, PK.pv);
  const pvMax = u16(data, PK.pvMax);
  if (niveau < 1 || niveau > 100 || pvMax > 2000 || pv > pvMax || u32(data, PK.statut) >= 0x2000) return false;
  for (let o = 0x92; o <= 0x9a; o += 2) if (u16(data, o) > 2000) return false;
  return true;
}
/** Le Pokémon d'équipe est-il à l'état de repos (début et fin lisibles) ? Faux quand le jeu est en train de le relire. */
export const pkStable = (pk) => pkValide(pk) && pkQueueJuste(pk);

/** La clé d'un Pokémon pour SoulDew (même forme que shared/live/parse.mjs : `pid-tid-sid`, pid sur 8 chiffres hexa). */
export function clePk(pk) {
  const { data } = decryptPK4(pk);
  return `${u32(data, PK.pid).toString(16).padStart(8, '0')}-${u16(data, PK.tid)}-${u16(data, PK.sid)}`;
}

/** Ce que l'interface a besoin de savoir d'un Pokémon d'équipe. */
export function lirePk(pk) {
  const { data, checksumOk } = decryptPK4(pk);
  const pv = u16(data, PK.pv);
  return {
    cle: `${u32(data, PK.pid).toString(16).padStart(8, '0')}-${u16(data, PK.tid)}-${u16(data, PK.sid)}`,
    pid: u32(data, PK.pid),
    espece: u16(data, PK.espece),
    niveau: data[PK.niveau],
    pv,
    pvMax: u16(data, PK.pvMax),
    statut: u32(data, PK.statut),
    pp: [0, 1, 2, 3].map((i) => data[PK.pp + i]),
    oeuf: ((u32(data, PK.iv) >>> 30) & 1) === 1,
    ko: pv === 0,
    valide: checksumOk,
  };
}

/**
 * La copie d'origine `pk` avec l'état de retour : PV (jamais au-delà des PV max), altération, PP (jamais plus que ce
 * que le Pokémon avait au départ : un prêt dépense des PP, il n'en donne pas). Rend de nouveaux octets chiffrés,
 * somme de contrôle recalculée. Le reste (expérience, niveau, objet, capacités) n'est pas touché.
 */
export function appliquerEtatPk(pk, { pv, statut, pp } = {}) {
  const { data } = decryptPK4(pk);
  const max = u16(data, PK.pvMax);
  if (Number.isInteger(pv)) w16(data, PK.pv, Math.max(0, Math.min(max, pv)));
  if (Number.isInteger(statut) && statut >= 0) w32(data, PK.statut, statut >>> 0);
  if (Array.isArray(pp)) {
    for (let i = 0; i < 4; i++) if (Number.isInteger(pp[i]) && pp[i] >= 0) data[PK.pp + i] = Math.min(data[PK.pp + i], pp[i]);
  }
  return encryptPK4(data);
}

/** Les octets en texte (pour le réseau et pour le document de la partie). */
export function pkEnBase64(pk) {
  let s = '';
  for (const b of pk) s += String.fromCharCode(b);
  return btoa(s);
}
/** Le texte en octets ; null si ce n'est pas du base64 d'une structure de 236 octets. */
export function pkDeBase64(texte) {
  if (typeof texte !== 'string' || texte.length !== 316 || !/^[A-Za-z0-9+/]+={0,2}$/.test(texte)) return null;
  try {
    const s = atob(texte);
    if (s.length !== PK_TAILLE) return null;
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
