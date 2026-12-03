// Gemeinsame Inhalte von Konfigurator und Datenblatt: Konfiguration aus der URL lesen und
// schreiben, Kennzahlen, Stückliste, Regeln und Wärmeschutz als HTML.

import { ROHWAND, VERBINDERSCHRAUBEN, OEFFNUNGEN, oeffnungsMasse } from "./wand.js";
import { THICK, wirksameZwischenpunkte } from "./sembla-core.js";
import { teilBild } from "./teilebilder.js";
import { daemmText, winddichteEbene } from "./waerme.js";
import { LIEFERUNG } from "./stueckliste.js";

export const de = (x, d = 2) => x.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d });
/** Millimeter mit Dezimalkomma, Nachkommastelle nur wenn nötig (12,5 mm). */
export const mmDe = (x) => x.toLocaleString("de-DE", { maximumFractionDigits: 1 });
export const m = (mm, d = 2) => `${de(mm / 1000, d)} m`;
/** Maß im 12,5-cm-Raster: drei Nachkommastellen nur, wo nötig (8,625 m statt 8,63 m). */
export const mRaster = (mm) => m(mm, Math.round(mm) % 10 ? 3 : 2);
/** Text für innerHTML: Namen aus den Daten können Sonderzeichen enthalten. */
export const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Stand der Rechnung. Ändert sich die Auslegung, steigt er; Datenblatt-Links tragen ihn als `v`
// und dazu die damals gewählten Dämmstärken (`dd`, `da`), damit verschickte Datenblätter gleich bleiben.
export const RECHENSTAND = 7;   // 7: einlagige Holz-UK ohne Dampfbremse, luftdicht ist der Innenputz (03.12.2026); 6: Steinverband ohne Kreuzfuge

// Voreinstellung und frühere Kennungen (alt → neu), damit alte Links nicht ins Leere laufen.
export const STANDARD = { fassade: "schindel", innen: "trockenbau_putz", ziel: "beg" };
const ALIAS = { fassade: {}, innen: {}, ziel: {} };

// Öffnungen in der URL: o=t21,f5,f33 (Art und Startraster), abweichende Maße angehängt:
// b Breite in Rastern, h Höhe in Lagen, u Brüstung in Lagen (o=t21b10h12,f5u3). Altform o=tuer&p=21.
function oeffnungenAusUrl(url) {
  const o = url.get("o");
  if (o === null) return [{ art: "tuer", pos: null }];
  if (o === "keine" || o === "") return [];
  if (o === "tuer" || o === "fenster") return [{ art: o, pos: url.has("p") ? +url.get("p") : null }];
  return o.split(",").map((s) => /^([tf])(\d+)?(?:b(\d+))?(?:h(\d+))?(?:u(\d+))?$/.exec(s.trim())).filter(Boolean)
    .map(([, a, p, b, h, u]) => {
      const x = { art: a === "t" ? "tuer" : "fenster", pos: p ? +p : null };
      for (const [k, v] of [["b", b], ["h", h], ["u", u]]) if (v) x[k] = +v;
      return x;
    })
    .filter((x, i, a) => a.slice(0, i).filter((y) => y.art === x.art).length < OEFFNUNGEN[x.art].max);
}

const zahl = (url, k) => (/^\d+$/.test(url.get(k) || "") ? +url.get(k) : null);

/** Konfiguration aus den URL-Parametern (l, h, o, f, i, w; im Datenblatt-Link auch v, dd, da). */
export function zustandAusUrl(url) {
  const z = {
    laenge_mm: zahl(url, "l") || 6000,
    raumhoehe_mm: zahl(url, "h") || 2850,
    oeffnungen: oeffnungenAusUrl(url),
    aktiv: -1,
    fassade: url.get("f") || STANDARD.fassade,
    innen: url.get("i") || STANDARD.innen,
    ziel: url.get("w") || STANDARD.ziel,
    stand: zahl(url, "v"),
  };
  if (zahl(url, "dd")) z.fest = { d: zahl(url, "dd"), da: zahl(url, "da") };
  return z;
}

function oeffnungKurz(x) {
  const def = OEFFNUNGEN[x.art], ms = oeffnungsMasse(x);
  return (x.art === "tuer" ? "t" : "f") + (Number.isFinite(x.pos) ? x.pos : "")
    + (ms.b !== def.breite_grid ? `b${ms.b}` : "") + (ms.h !== def.lagen ? `h${ms.h}` : "") + (ms.u !== def.l0 ? `u${ms.u}` : "");
}

/** URL-Parameter der Konfiguration, mit den aufgelösten Werten aus dem Ergebnis. */
export function urlParameter(zustand, r) {
  const k = r.kennzahlen;
  const o = zustand.oeffnungen.map(oeffnungKurz).join(",") || "keine";
  return { l: k.laenge_mm, h: k.raumhoehe_mm, o, f: zustand.fassade, i: zustand.innen, w: zustand.ziel };
}

/** Parameter für den Datenblatt-Link: Konfiguration plus Rechenstand und die gewählten Dämmstärken. */
export function datenblattParameter(zustand, r) {
  const p = { ...urlParameter(zustand, r), v: RECHENSTAND };
  if (r.fassade?.daemmstufen) {
    p.dd = r.fassade.daemmung_mm;
    if (r.fassade.daemmung_aussen_mm) p.da = r.fassade.daemmung_aussen_mm;
  }
  return p;
}

/**
 * Aufbauten der Wahl. Frühere Kennungen werden umgeschrieben; unbekannte fallen auf die
 * Voreinstellung zurück und stehen in `zustand.ersetzt`, damit die Seite darauf hinweisen kann.
 * Zurückgezogene Varianten mit `ersatz` gehen im Konfigurator auf ihren Nachfolger über
 * (`zustand.umgestellt`: [alt, neu]); das Datenblatt rechnet sie unverändert weiter.
 */
export function aufbauWahl(A, zustand, { nurFreigegeben = false } = {}) {
  const ersetzt = [], umgestellt = [];
  const waehle = (liste, art, id) => {
    const gefunden = liste.find((x) => x.id === (ALIAS[art][id] || id));
    const nachfolger = nurFreigegeben && gefunden?.freigegeben === false && gefunden.ersatz
      && liste.find((x) => x.id === gefunden.ersatz && x.freigegeben !== false);
    if (nachfolger) { umgestellt.push([gefunden, nachfolger]); return nachfolger; }
    const treffer = gefunden && (!nurFreigegeben || gefunden.freigegeben !== false) ? gefunden : null;
    if (treffer) return treffer;
    ersetzt.push(art);
    return liste.find((x) => x.id === STANDARD[art]) || liste.find((x) => x.freigegeben !== false) || liste[0];
  };
  const roh = waehle(A.fassaden, "fassade", zustand.fassade);
  let innen = waehle(A.innen, "innen", zustand.innen);
  // Einlagige Holz-UK nur mit luftdichter Innenseite (Putz): Eine Dampfbremse auf dem Stein wäre an
  // jedem Verbinder durchstoßen. Im Konfigurator wird die Innenseite umgestellt (`innenAngepasst`).
  let innenAngepasst = null;
  if (nurFreigegeben && roh.nur_mit_luftdichter_innenseite && !innen.luftdicht) {
    const neu = A.innen.find((x) => x.id === STANDARD.innen && x.luftdicht) || A.innen.find((x) => x.luftdicht && x.freigegeben !== false);
    if (neu) { innenAngepasst = [innen, neu]; innen = neu; }
  }
  const ziel = waehle(A.waerme.ziele, "ziel", zustand.ziel);
  Object.assign(zustand, { fassade: roh.id, innen: innen.id, ziel: ziel.id, ersetzt, umgestellt, innenAngepasst });
  // Feste Dämmstärken nur, wenn sie zu den Stufen dieser Fassade passen.
  const st = roh.daemmstufen;
  const fest = zustand.fest && st && st.dicken.includes(zustand.fest.d)
    && (!st.aussen || st.aussen.dicken.includes(zustand.fest.da)) ? zustand.fest : null;
  return { roh, innen, ziel, verbinder: A.verbinder, waerme: { kennwerte: A.waerme, ziel_U: ziel.U, ...(fest ? { fest } : {}) } };
}

/**
 * Kennwerte als Kacheln in drei Gruppen (Material, Geometrie, Bauphysik & Gewicht):
 * Bezeichnung über der Zahl, Einheit an der Zahl, Erläuterung darunter.
 * kurz: nur Steine, Wandfläche, Wanddicke, U-Wert und Gewicht (Konfigurator); das Datenblatt zeigt alle.
 */
export function kachelnHtml(r, { kurz = false } = {}) {
  const k = r.kennzahlen, fassade = r.fassade;
  const KURZ = new Set(["steine", "flaeche", "dicke", "u", "gewicht"]);
  const gruppen = [
    ["material", "Material", [
      ["steine", "Steine", k.steine, "", `${k.i3} × i3, ${k.i2} × i2`],
      ["achsen", "Spannachsen", k.spannachsen, "", "M10, vorgespannt"],
      ["verbinder", "Verbinder", `${k.verbinder_fa} / ${k.verbinder_ia}`, "", "Fassade / innen"],
    ]],
    ["geometrie", "Geometrie", [
      ["flaeche", "Wandfläche", de(k.flaeche_m2, 1), "m²", r.w.openings.length ? "ohne Öffnungen" : ""],
      ["dicke", "Wanddicke", Number.isInteger(k.dicke_gesamt_mm) ? k.dicke_gesamt_mm : de(k.dicke_gesamt_mm, 1), "mm", "gesamt"],   // wie im Schnitt, z. B. 437,5
      ["lagen", "Lagen", k.lagen, "", k.ausgleich_mm ? `oben ${k.ausgleich_mm} mm Ausgleich` : "à 20 cm"],
    ]],
    ["bauphysik", "Bauphysik & Gewicht", [
      ...(fassade.daemmstufen ? [["u", "U-Wert", de(r.waerme.U, 3), "W/(m²K)", `${daemmText(fassade)} Dämmung`]] : []),
      ["gewicht", "Gewicht Rohwand", de(k.gewicht_rohwand_kg / 1000, 1), "t", `${ROHWAND.flaechengewicht_kg_m2} kg/m²`],
    ]],
  ];
  const kachel = ([, bez, wert, einheit, detail]) => `<div class="kachel"><span class="bez">${bez}</span>`
    + `<span class="wert">${wert}${einheit ? ` <small class="einheit">${einheit}</small>` : ""}</span>`
    + (detail ? `<span class="detail">${detail}</span>` : "") + `</div>`;
  return gruppen.map(([id, titel, liste]) => [id, titel, liste.filter(([kid]) => !kurz || KURZ.has(kid))])
    .filter(([, , liste]) => liste.length)
    .map(([id, titel, liste]) => `<section class="kgruppe g-${id}" style="--n:${liste.length}" aria-label="${titel}">`
      + `<p class="kgruppe-titel">${titel}</p><div class="kgruppe-kacheln">${liste.map(kachel).join("")}</div></section>`).join("");
}

/** Zwischentitel, wo der Lieferumfang wechselt (Lieferung Polycare → bauseits). */
function lieferungWechsel(gruppen, i) {
  return i === 0 || gruppen[i - 1].lieferung !== gruppen[i].lieferung ? gruppen[i].lieferung : null;
}

const BAUSEITS_HINWEIS = "Beispielhaft angegeben. Die Planenden planen, bemessen und schreiben diese Schichten eigenverantwortlich aus; es gelten die Angaben der jeweiligen Hersteller.";

export function stuecklisteHtml(gruppen, materialien) {
  const zahl = (t) => (t.einheit === "Stk" ? String(t.menge) : de(t.menge, 1));
  return gruppen.map((g, i) => {
    const l = lieferungWechsel(gruppen, i);
    return (l ? `<h3 class="lieferung l-${l}">${LIEFERUNG[l]}</h3>${l === "bauseits" ? `<p class="klein lieferung-hinweis">${BAUSEITS_HINWEIS}</p>` : ""}` : "") + `
    <section class="teilgruppe l-${g.lieferung}">
      <h4>${g.titel}</h4>
      <div class="teilraster">${g.teile.map((t) => `
        <div class="teil" title="${esc(t.name)}${t.detail ? ` · ${esc(t.detail)}` : ""}">
          ${teilBild(t, materialien)}
          <span class="menge">${t.ca ? "<small>ca.</small> " : ""}${zahl(t)} <small>${t.einheit}</small></span>
          <span class="name">${esc(t.name)}${t.detail ? ` · ${esc(t.detail)}` : ""}</span>
        </div>`).join("")}
      </div>
    </section>`;
  }).join("");
}

/** Stückliste in einer Zeile je Gruppe (Konfigurator); die Einzelpositionen stehen darunter aufklappbar. */
export function stuecklisteKurzHtml(gruppen, r) {
  const k = r.kennzahlen;
  const stk = (g) => g.teile.filter((t) => t.einheit === "Stk").reduce((a, t) => a + t.menge, 0);
  const zeile = (g) => g.id === "wand" ? `${stk(g)} Steine`
    : g.id === "spann" ? `${k.spannachsen} Spannachsen`
    : g.id === "verbinder" ? `${k.verbinder_fa + k.verbinder_ia} Verbinder`
    : g.teile.length === 1 ? "1 Position" : `${g.teile.length} Positionen`;
  return `<ul class="teile-kurz">${gruppen.map((g, i) => {
    const l = lieferungWechsel(gruppen, i);
    return (l ? `<li class="lieferung l-${l}">${LIEFERUNG[l]}</li>` : "") + `<li><b>${esc(g.titel)}</b><span>${zeile(g)}</span></li>`;
  }).join("")}</ul>`;
}

/**
 * Anschlüsse an Boden, Decke und Seitenwände (Feedback Robert, Felix B20). Ohne Zahlen, die das
 * Planungsteam noch bestätigen muss; die stehen als Platzhalter im LV.
 */
function anschluesseText(r) {
  const n = r.w.deckenanschlusspunkte?.length || 0;
  return `<b>Anschlüsse:</b> Unten steht die Wand auf Bodenblechen, die mit Ausgleichsblechen nach Laser ausgerichtet und mit Vergussmasse unterfüttert werden.`
    + ` Oben hält ${n ? `auf jeder Spannachse ein Deckenwinkel-Set (${n} Stück)` : "ein Deckenwinkel-Set auf jeder Spannachse"} die Wand seitlich: ein Wandwinkel auf der Spannplatte und ein Deckenwinkel an der Rohdecke, gleitend verbunden.`
    + ` So kann sich die Decke durchbiegen, ohne auf die Wand zu drücken; die Fuge zur Decke wird gedämmt und elastisch geschlossen.`
    + ` Seitlich schließt die Wand mit einem Trennstreifen aus Mineralwolle an, beidseitig elastisch verfugt. Ecken und Stöße mit weiteren SEMBLA-Wänden werden im Steinverband verzahnt; das plant das Planungsteam.`;
}

/**
 * Annahmen für Planende (Datenblatt, Feedback Felix B11): Lastannahmen und Ausnutzung der
 * Verbinder, Lastabtrag des Eigengewichts, Schrauben. Leer ohne Ausbau.
 */
export function planungHtml(r, innen) {
  const b = r.bemessung || {}, pz = (x) => `${Math.round(x * 100)} %`, li = [];
  if (b.fa || b.ia) {
    li.push(`<b>Lastannahmen:</b> Windsog in Windzone 2 (Binnenland), Gebäude bis 10 m hoch, an der Gebäudeecke angesetzt. Für andere Standorte ändert sich die Verbinderdichte.`);
    const aus = [];
    if (b.fa) aus.push(`außen höchstens ${pz(b.fa.max)}`);
    if (b.ia) aus.push(`innen höchstens ${pz(b.ia.max)}`);
    const ergaenzt = (b.fa?.ergaenzt || 0) + (b.ia?.ergaenzt || 0);
    li.push(`<b>Ausnutzung der Verbinder:</b> ${aus.join(", ")}.${ergaenzt ? ` Dafür sind ${ergaenzt} Verbinder zusätzlich zum Regelraster gesetzt.` : ""} Die Verbinder tragen nur Zug aus Windsog und der Ausmitte der Bekleidung.`);
    li.push(`<b>Eigengewicht:</b> ${b.fa ? "außen ein Fußauflager je Achse und Auflager über Öffnungen" : ""}${b.fa && b.ia ? "; " : ""}${b.ia ? "innen eine Schwelle am Boden und Riegel über Öffnungen" : ""}. Die Klemmung der Verbinder entlang der Verbindernut wird nicht angesetzt, weil sie beim Schwinden des Holzes nachlässt.`);
  }
  if (r.schraube && r.schraube.laenge_mm) {
    li.push(`<b>Schrauben:</b> Latte → KVH: ${r.schraube.bezeichnung.replace(/ Latte → KVH$/, "")} ${r.schraube.durchmesser_mm} × ${r.schraube.laenge_mm} (${r.schraube.begruendung}). Verbinder: Fassade ${VERBINDERSCHRAUBEN.fa}, innen ${VERBINDERSCHRAUBEN.ia}.`);
  } else if (innen?.schichten?.length && b.ia) {
    li.push(`<b>Schrauben:</b> Verbinder innen ${VERBINDERSCHRAUBEN.ia}.`);
  }
  return li.map((t) => `<li><span>${t}</span></li>`).join("");
}

/** Hinweis zum Lieferumfang (Datenblatt Seite 1, Text nach Felix, Feedback B23). */
export const LIEFERUMFANG_TEXT = "Polycare liefert das SEMBLA-Wandsystem: Steine, Spannsystem, Verbinder und Anschlussteile (in der Stückliste unter „Lieferung Polycare“). "
  + "Alle weiteren Schichten wie Unterkonstruktion, Dämmung, Fassade und Innenausbau sind beispielhaft angegeben. Sie werden durch die Planenden eigenverantwortlich geplant, bemessen und ausgeschrieben; es gelten die Angaben der jeweiligen Hersteller. "
  + "Statik, Brandschutz, Schallschutz und der energetische Nachweis sind projektbezogen zu führen.";

/**
 * Regeln als Listenpunkte. mitRegler: Hinweis auf den Rückbau-Regler (nur im Konfigurator).
 * kurz: nur Raster, trocken vorgespannt, lösbar und zirkulär (Konfigurator); Bemessung,
 * Schrauben und Verwendbarkeit stehen im Datenblatt.
 */
export function regelnHtml(r, innen, mitRegler = true, { kurz = false } = {}) {
  const k = r.kennzahlen, fassade = r.fassade;
  if (kurz) {
    const ausbau = fassade.schichten.length || innen.schichten.length;
    return [
      `<b>Raster:</b> ${m(k.laenge_mm, 3).replace(/0 m$/, " m")} = ${k.laenge_mm / 125} × 12,5 cm, die Stoßfugen von Lage zu Lage versetzt.`,
      `<b>Trocken und vorgespannt:</b> kein Mörtel. ${k.spannachsen} Gewindestangen spannen die Lagen zusammen.`,
      `<b>Angeschlossen, nicht eingespannt:</b> unten auf Bodenblechen, oben hält je Spannachse ein gleitender Deckenwinkel die Wand, seitlich trennt ein Mineralwolle-Streifen.`,
      `<b>Lösbar und zirkulär:</b> ${ausbau ? `${k.verbinder_fa + k.verbinder_ia} Verbinder sitzen in den Verbindernuten, gebohrt oder gedübelt wird nicht. ` : ""}Jede Schicht ist sortenrein trennbar, mindestens 90 % der ${k.steine} Steine sind wiederverwendbar.${mitRegler ? " Probieren Sie den Rückbau-Regler." : ""}`,
    ].map((t) => `<li><span>${t}</span></li>`).join("");
  }
  const zp = wirksameZwischenpunkte(r.w).length;
  const li = [
    `<b>Raster:</b> ${m(k.laenge_mm, 3).replace(/0 m$/, " m")} = ${k.laenge_mm / 125} × 12,5 cm. Lange i3-Steine füllen die Wand, kurze i2 nur an den Enden. Die Stoßfugen sind von Lage zu Lage versetzt.`,
    `<b>Trocken und vorgespannt:</b> kein Mörtel. ${k.spannachsen} Gewindestangen laufen durch die Kammern und spannen die Lagen zwischen Bodenblech und Spannplatte zusammen. Die Spannachsen haben höchstens 37,5 cm Abstand (drei Raster).${zp ? ` Etwa auf halber Höhe jedes Spannstrangs sitzt ein Einlegeblech mit Mutter (${zp} Stück): Es hält die Stange beim Aufmauern mittig in der Kammer.` : ""}`,
    anschluesseText(r),
  ];
  if (fassade.schichten.length || innen.schichten.length) {
    li.push(`<b>Lösbare Verbinder:</b> ${k.verbinder_fa + k.verbinder_ia} Verbinder sitzen in den Verbindernuten, immer in Steinmitte und nie in einer Fuge. In den Stein wird nicht gebohrt oder gedübelt; befestigt werden nur die Anschlüsse an Boden und Decke.`);
    if (r.bemessung?.fa || r.bemessung?.ia)
      li.push(`<b>Verbinder bemessen:</b> Jeder Verbinder hält den Windsog mit Reserve, das Gewicht der Bekleidung tragen Auflager. Vorbemessung, ersetzt keine Statik; die Annahmen stehen unten.`);
  }
  li.push(fassade.schichten.length
    ? `<b>Verwendbarkeit:</b> Für SEMBLA als nichttragende Innenwand ist ein allgemeines bauaufsichtliches Prüfzeugnis (abP) in Vorbereitung. Mit vorgehängter Fassade braucht die Wand eine Zustimmung im Einzelfall.`
    : `<b>Verwendbarkeit:</b> nichttragende Innenwand nach DIN 4103-1; das allgemeine bauaufsichtliche Prüfzeugnis (abP) ist in Vorbereitung.`);
  li.push(`<b>Zirkulär:</b> Jede Schicht ist sortenrein trennbar, mindestens 90 % der ${k.steine} Steine sind wiederverwendbar.${mitRegler ? " Probieren Sie den Rückbau-Regler." : ""}`);
  return li.map((t) => `<li><span>${t}</span></li>`).join("");
}

/** Verwendbarkeit in einer Zeile (Kleingedrucktes im Konfigurator). */
export function verwendbarkeitText(r) {
  return r.fassade.schichten.length
    ? "Verwendbarkeit: abP für SEMBLA als nichttragende Innenwand in Vorbereitung; mit vorgehängter Fassade Zustimmung im Einzelfall."
    : "Verwendbarkeit: nichttragende Innenwand nach DIN 4103-1, abP in Vorbereitung.";
}

export function hinweiseHtml(r) {
  return r.hinweise.map((t) => `<li><span>${t}</span></li>`).join("");
}

/** Wärmeschutz. rechenweg: "offen" (Datenblatt) oder "einklappen": Schichten, Tauwasserschutz und Rechenweg hinter „Rechenweg anzeigen“. */
export function waermeHtml(r, innen, A, zielId, { rechenweg = "offen" } = {}) {
  const kw = A.waerme, w = r.waerme, fassade = r.fassade;
  const roh = A.fassaden.find((f) => f.id === fassade.id);
  if (!roh.daemmstufen) {
    return `<p>Ohne Fassade bleibt die Rohwand ungedämmt (U ≈ ${de(w.U, 1)} W/(m²K)). Für beheizte Räume wählen Sie eine gedämmte Fassade.</p>`;
  }
  const sd = (s) => (s.sd != null ? s.sd : s.mu != null ? s.mu * s.dicke / 1000 : null);
  const schicht = (s, aussen) => `<tr><td>${esc(s.name)}</td><td class="zahl">${mmDe(s.dicke)} mm</td>
    <td class="zahl">${s.lambda ? de(s.lambda, 3) : "–"}</td><td class="zahl">${sd(s) != null ? de(sd(s)) : "–"}</td>
    <td>${s.lambda || s.sd ? "" : aussen ? "hinterlüftet, nicht angesetzt" : s.art === "halter" ? "Wärmebrücke als Zuschlag" : ""}</td></tr>`;
  const innenS = [...innen.schichten].reverse().map((s) => schicht(s, false)).join("");
  let hinterLuft = false;
  const aussenS = fassade.schichten.map((s) => { if (s.art === "latte_v") hinterLuft = true; return schicht(s, hinterLuft && !s.lambda); }).join("");
  // Kein Bezug auf Förderprogramme oder Bestandsanforderungen: Die Wand ist ein Neubauprodukt, den
  // Nachweis führt das Gebäude. Die Dämmstärke ist auf einen festen U-Wert ausgelegt (Datenblatt-Link: `w`).
  const ziel = kw.ziele.find((z) => z.id === zielId) || kw.ziele[0];
  return `
    <p><b>U = ${de(w.U, 3)} W/(m²K)</b> für ${fassade.name} mit ${daemmText(fassade)} Dämmung und Innenseite ${innen.name}.
      Die Dämmstärke ist auf U ${ziel.richtwert ? "≈" : "≤"} ${de(ziel.U)} W/(m²K) ausgelegt; den energetischen Nachweis führt das Gebäude.</p>
    ${rechenweg === "einklappen" ? `${feuchteKurz(w.feuchte)}<details class="rechenweg"><summary>Rechenweg anzeigen</summary>` : ""}
    ${feuchteHtml(w.feuchte, kw, fassade)}
    <h3>Schichten von innen nach außen</h3>
    <div class="tabelle"><table>
      <thead><tr><th>Schicht</th><th class="zahl">Dicke</th><th class="zahl">λ W/(m·K)</th><th class="zahl">s<sub>d</sub> m</th><th></th></tr></thead>
      <tbody>${innenS}<tr><td>SEMBLA-Stein</td><td class="zahl">125 mm</td><td class="zahl">–</td><td class="zahl">${kw.stein.mu ? de(kw.stein.mu * THICK / 1000) : "–"}</td><td>R = ${de(kw.stein.R)} m²K/W${kw.stein.mu ? "" : ", als Dampfbremse nicht angesetzt"}</td></tr>${aussenS}</tbody></table></div>
    <p class="klein">Rechnung nach DIN EN ISO 6946: Mittel aus oberem und unterem Grenzwert für Schichten mit Holz im Gefach, R<sub>si</sub> = ${de(kw.Rsi)}, R<sub>se</sub> = ${de(fassade.hinterlueftet ? kw.Rse_hinterlueftet : kw.Rse)}${fassade.hinterlueftet ? " (hinterlüftet)" : ""}.
      λ sind Bemessungswerte (Wärmeleitstufe); für den Nachweis gilt der Wert des eingesetzten Produkts. ${kw.stein.quelle}. ${kw.stein.quelle_mu}.
      ${w.schrauben ? `Holzbauschrauben durch die Holzfaserplatte nach DIN EN ISO 6946 Anhang F: + ${de(w.schrauben, 3)} W/(m²K).` : ""} ${w.zuschlag ? `Wandhalter: ${de(w.halterJeM2, 1)} je m² (einer je Verbinder) × χ = ${de(kw.halter.chi_W_K, 3)} W/K = + ${de(w.zuschlag, 3)} W/(m²K).` : ""}
      Wärmebrücken an Anschlüssen (Sockel, Fenster, Decke, Ecken) sind nicht enthalten; im GEG-Nachweis werden sie mit einem Zuschlag ΔU<sub>WB</sub> (pauschal 0,10 bzw. 0,05 W/(m²K) mit Gleichwertigkeitsnachweis) oder detailliert berücksichtigt.
      Vorbemessung: Den Nachweis nach GEG für das Gebäude führt die Energieberatung.</p>
    ${rechenweg === "einklappen" ? "</details>" : ""}`;
}

/** Tauwasserschutz in einer Zeile, für die eingeklappte Darstellung. */
function feuchteKurz(fe) {
  if (!fe) return "";
  const ok = fe.ok;
  return `<p class="feuchte-kurz">Tauwasserschutz nach DIN 4108-3: ${ok ? '<span class="u-ok">✓ erfüllt</span>' : '<span class="u-nein">✗ nicht erfüllt</span>, Details im Rechenweg'}</p>`;
}

/** Tauwasserschutz nach DIN 4108-3: luftdichte Ebene, Temperatur an der Dampfbremse, Glaser. */
export function feuchteHtml(fe, kw, fassade = null) {
  if (!fe) return "";
  const f = kw.feuchte, g = fe.glaser, b = fe.bahn;
  const zeichen = (ok) => `<span class="${ok ? "u-ok" : "u-nein"}">${ok ? "✓" : "✗"}</span>`;
  const li = [];
  if (fe.luftdicht === "innen") li.push(`<b>Luftdichte Ebene innen:</b> der Putz, mit überputzten Plattenstößen. Steckdosen und Schalter als luftdichte Hohlwanddosen, Durchführungen und Anschlüsse an Boden, Decke und Fenster luftdicht ausführen.${b ? "" : " Eine Dampfbremse ist nicht erforderlich: Die luftdichte Ebene liegt innen (Putz), nach außen ist der Aufbau diffusionsoffen."}`);
  else if (fe.luftdicht === "bahn") li.push(`<b>Luftdichte Ebene außen:</b> Die Steinfugen sind nicht luftdicht. ${b?.einbau || "Die Dampfbremse wird nach der Gefachdämmung auf die Holz-UK getackert und an Stößen, Rändern und Anschlüssen luftdicht verklebt. Die Schrauben der senkrechten Lattung durchdringen sie unter Pressung; das gilt nach DIN 4108-7, 6.1.2 als ausreichend luftdicht."} Damit Raumluft an der Bahn nicht kondensiert, muss sie warm genug bleiben.`);
  else li.push(`<b>Keine luftdichte Ebene:</b> Die Steinfugen sind nicht luftdicht, und dieser Aufbau hat keine luftdichte Schicht. Innenseite verputzen oder eine luftdichte Bahn vorsehen. ${zeichen(false)}`);
  const wind = winddichteEbene(fassade);
  if (wind) li.push(`<b>Winddichte Ebene außen:</b> die ${wind.name}, ${wind.stoesse}. Der Stein ist trocken gefügt, seine Fugen und Kammern leiten Luft. Damit kalte Außenluft die Dämmung nicht hinterströmt, schließt die ${wind.name} an allen Rändern winddicht an: am Sockel, oben an der Decke, an den Wandenden und an den Laibungen von Fenstern und Türen. Die Schrauben der Lattung durchdringen sie unter Pressung; die Verbinder liegen dahinter und durchstoßen sie nicht.`);
  if (b) {
    const urteil = b.ok ? zeichen(true) : fe.bahnPflicht ? `${zeichen(false)} zu kalt` : "Unter dem Taupunkt; zulässig, weil die Innenseite luftdicht ist und der Glaser-Nachweis aufgeht";
    li.push(`<b>Temperatur an der Dampfbremse:</b> ${de(b.theta, 1)} °C bei ${de(f.tau.theta_e, 0)} °C außen, Taupunkt der Raumluft ${de(b.taupunkt, 1)} °C, Abstand ${de(b.theta - b.taupunkt, 1)} K. R außen / R innen = ${de(b.verhaeltnis)}; Planungsregel mindestens ${de(b.verhaeltnis_min, 1)}, Grenze aus dem Taupunkt ${de(b.verhaeltnis_din)}. ${urteil}`);
  }
  li.push(g.tauwasser_kg_m2 > 0
    ? `<b>Glaser-Verfahren:</b> ${de(g.tauwasser_kg_m2, 3)} kg/m² Tauwasser an ${g.ebenen.map(esc).join(", ")}, zulässig ${de(g.grenze_kg_m2, 1)} kg/m². Verdunstung im Sommer ${de(g.verdunstung_kg_m2, 2)} kg/m².${g.holz.map((h) => ` Feuchtezunahme ${esc(h.name)}: ${de(h.zunahme * 100, 1)} %, zulässig ${de(h.max * 100, 0)} %.`).join("")} ${zeichen(g.ok)}`
    : `<b>Glaser-Verfahren:</b> kein Tauwasser im Bauteil. ${zeichen(true)}`);
  return `
    <h3>Tauwasserschutz nach DIN 4108-3</h3>
    <ul class="feuchte">${li.map((t) => `<li>${t}</li>`).join("")}</ul>
    <p class="klein">Tauperiode ${de(f.tau.theta_i, 0)} °C / ${de(f.tau.phi_i * 100, 0)} % innen, ${de(f.tau.theta_e, 0)} °C / ${de(f.tau.phi_e * 100, 0)} % außen, je ${f.tau.stunden} h; R<sub>si</sub> = ${de(f.Rsi)}, R<sub>se</sub> = ${de(f.Rse)}; Gefachschnitt bis zur Hinterlüftung. Bedingung an der Bahn: Temperatur ≥ Taupunkt, daraus R außen / R innen ≥ (θ<sub>s</sub> − θ<sub>e</sub>) / (θ<sub>i</sub> − θ<sub>s</sub>); geplant wird mit mindestens ${de(f.bahn_verhaeltnis_min || 0, 1)}. ${f.quelle_analyse || ""}</p>`;
}
