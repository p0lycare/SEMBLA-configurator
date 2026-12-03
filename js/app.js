// Oberfläche: Zustand, Bedienelemente, Kennzahlen, Regeln. Die Konfiguration steht in der URL
// (?l=…&h=…), damit sich ein Stand teilen lässt, und im localStorage, damit sie ein Neuladen übersteht.

import { wirksameZwischenpunkte } from "./sembla-core.js";
import { berechne, zusammenfassung, GRENZEN, DECKENFUGE_MM, OEFFNUNGEN, oeffnungsMasse, masseText } from "./wand.js";
import { zeichne } from "./ansicht2d.js";
import { zeichneSchnitt } from "./schnitt2d.js";
import { eingebettet, hoeheMelden, formularOeffnen, ereignis } from "./einbettung.js";
import { stueckliste, alsCsv } from "./stueckliste.js";
import { de, m, mRaster, esc, zustandAusUrl, urlParameter, STANDARD, datenblattParameter, aufbauWahl, kachelnHtml, stuecklisteHtml, stuecklisteKurzHtml, regelnHtml, verwendbarkeitText, waermeHtml } from "./inhalte.js";
import { datenblattAnfrage } from "./anfrage.js";

const $ = (id) => document.getElementById(id);
const A = await fetch(new URL("../data/aufbauten.json", import.meta.url))
  .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .catch(() => null);
if (!A) {
  document.querySelector(".layout").innerHTML = '<p class="hinweis" role="alert">Die Daten des Konfigurators konnten nicht geladen werden. Bitte laden Sie die Seite neu.</p>';
  throw new Error("aufbauten.json nicht geladen");
}

// Die letzte Konfiguration bleibt im Browser gespeichert. Ein geteilter Link mit Konfiguration hat
// Vorrang; ohne Parameter in der URL gilt der gespeicherte Stand.
const SPEICHER = "sembla-konfiguration";
const KONFIG_PARAMETER = ["l", "h", "o", "f", "i", "w"];
const speicher = {
  lesen: () => { try { return JSON.parse(localStorage.getItem(SPEICHER) || "null"); } catch { return null; } },
  schreiben: (p) => { try { localStorage.setItem(SPEICHER, JSON.stringify(p)); } catch { /* privat oder blockiert */ } },
  loeschen: () => { try { localStorage.removeItem(SPEICHER); } catch { /* privat oder blockiert */ } },
};
const url = new URLSearchParams(location.search);
if (url.get("compact") === "1" || eingebettet) document.documentElement.classList.add("kompakt");
if (!KONFIG_PARAMETER.some((k) => url.has(k))) {
  const gespeichert = speicher.lesen();
  if (gespeichert) for (const k of KONFIG_PARAMETER) if (gespeichert[k] != null) url.set(k, gespeichert[k]);
}

const zustand = { ...zustandAusUrl(url), ansicht: "3d" };
delete zustand.fest;   // gespeicherte Dämmstärken gelten nur im Datenblatt; hier wird neu ausgelegt
let ergebnis = null;
let gewaehltInnen = null;   // Innenseite der letzten Rechnung, für den Schnitt
let linkHinweise = null;
const wahlKennung = () => `${zustand.fassade}|${zustand.innen}|${zustand.ziel}`;
// Hinweis zu einer Umstellung bei der Wahl; gilt, bis eine andere Variante gewählt wird.
const wahlHinweis = (text) => { linkHinweise = { wahl: wahlKennung(), texte: [text] }; };

// ---------- 3D (verzögert geladen; ohne WebGL bleibt die 2D-Ansicht) ----------
let modell = null;
import("./modell3d.js").then((mod) => {
  modell = mod.erstelle($("canvas3d"));
  if (!modell) { $("glFehler").hidden = false; ansicht("aussen"); }
  else { modell.setze({ ebenen }); aktualisieren(); }
}).catch(() => { $("glFehler").hidden = false; ansicht("aussen"); });

// ---------- Eingaben ----------
function pills(el, aktiv, beiKlick) {
  el.querySelectorAll("button").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.wert === aktiv));
    b.onclick = () => beiKlick(b.dataset.wert);
  });
}

$("laenge").value = zustand.laenge_mm;
// Höhe nur in vollen Lagen à 20 cm, ohne Ausgleichslage: Der Regler stellt die Wandhöhe ein, die
// Raumhöhe ist Wandhöhe plus Deckenfuge. Ältere Links mit freier Raumhöhe werden abgerundet.
const LAGE = 200, WAND = { min: 2400, max: 4800 };
const wandhoehe = (raum) => Math.min(Math.max(Math.floor((raum - DECKENFUGE_MM) / LAGE) * LAGE, WAND.min), WAND.max);
zustand.raumhoehe_mm = wandhoehe(zustand.raumhoehe_mm) + DECKENFUGE_MM;
$("hoehe").min = WAND.min; $("hoehe").max = WAND.max; $("hoehe").step = LAGE;
$("hoehe").value = zustand.raumhoehe_mm - DECKENFUGE_MM;
$("laenge").min = GRENZEN.laengeMin; $("laenge").max = GRENZEN.laengeMax;
$("laenge").oninput = (e) => { zustand.laenge_mm = +e.target.value; kollision = null; $("oeffnungHinweis").hidden = true; planen(); };
$("hoehe").oninput = (e) => { zustand.raumhoehe_mm = +e.target.value + DECKENFUGE_MM; kollision = null; $("oeffnungHinweis").hidden = true; planen(); };
const meter = (mm) => `${de(mm / 1000, Math.round(mm) % 10 ? 3 : 2)} Meter`;

// ---------- Öffnungen ----------
const MASSE = { b: ["Breite", 125], h: ["Höhe", 200], u: ["Brüstung", 200] };
function masseAuswahl(o, i) {
  const B = OEFFNUNGEN[o.art].bereich;
  return Object.entries(MASSE).filter(([k]) => B[k][1] > B[k][0]).map(([k, [name, schritt]]) => {
    const opts = [];
    for (let n = B[k][0]; n <= B[k][1]; n++) opts.push(`<option value="${n}">${de(n * schritt / 1000, n * schritt % 10 ? 3 : 2)} m</option>`);
    return `<label class="mass">${name}<select data-mass="${k}" data-i="${i}">${opts.join("")}</select></label>`;
  }).join("");
}
let listenSchluessel = "";
// Kollision (Feedback Felix 1.6): Die bewegte Öffnung passt nicht an die gewünschte Stelle und rastet
// woandershin. {i, wunsch, gesetzt, grund, x0, x1, l0, l1} oder null; gezeigt in der Zeile, als
// Hinweis unter der Vorschau und als roter Kasten in 2D und 3D, bis die nächste Eingabe passt.
let kollision = null, bewegt = false, fokusNachEntfernen = false, letzteHinweise = null;
/** Warum die Öffnung i nicht ab Raster `wunsch` sitzen kann; null, wenn sie nur im Steinverband einrastet. */
function kollisionsGrund(r, i, wunsch) {
  const o = zustand.oeffnungen[i], b = oeffnungsMasse(o).b, N = r.w.length_mm / 125;
  if (wunsch < 2 || wunsch + b > N - 2) return "zu nah am Wandende (mindestens 25 cm Wand)";
  const name = (j) => { const a = zustand.oeffnungen[j].art, nr = zustand.oeffnungen.slice(0, j + 1).filter((x) => x.art === a).length;
    return `${OEFFNUNGEN[a].name}${zustand.oeffnungen.filter((x) => x.art === a).length > 1 || a === "fenster" ? ` ${nr}` : ""}`; };
  const andere = r.oeffnungen.map((x, j) => ({ x, j })).filter(({ x, j }) => x && j !== i && x.g0 < wunsch + b + 2 && x.g1 > wunsch - 2);
  const namen = (l) => l.map(({ j }) => name(j)).join(" und ");
  const ueber = andere.filter(({ x }) => x.g0 < wunsch + b && x.g1 > wunsch);
  if (ueber.length) return `überschneidet sich mit ${namen(ueber)}`;
  if (andere.length) return `zu nah an ${namen(andere)} (dazwischen mindestens 25 cm Wand)`;
  return null;   // nur Einrasten im Steinverband: normales Raster, keine Kollision
}
// Nur eine Öffnung zeigt Regler und Maße, die übrigen sind eine Zeile (Klick auf den Titel klappt sie auf).
let offen = 0;
function oeffnungenZeichnen(r) {
  const N = r.w.length_mm / 125;
  const schluessel = zustand.oeffnungen.map((o) => o.art).join();
  const liste = $("oeffnungsliste");
  const titel = (i) => {
    const o = zustand.oeffnungen[i], gleiche = zustand.oeffnungen.filter((x) => x.art === o.art);
    const nr = zustand.oeffnungen.slice(0, i + 1).filter((x) => x.art === o.art).length;
    return gleiche.length > 1 || o.art === "fenster" ? `${OEFFNUNGEN[o.art].name} ${nr}` : OEFFNUNGEN[o.art].name;
  };
  if (schluessel !== listenSchluessel) {
    listenSchluessel = schluessel;
    liste.innerHTML = zustand.oeffnungen.map((o, i) => `<div class="oeffnung-zeile" data-i="${i}">
        <span class="zeile"><button type="button" class="oeffnung-titel" data-auf="${i}"><b>${titel(i)}</b><span class="klein mono" data-info></span></button>
          <button type="button" class="entfernen" data-weg="${i}" aria-label="${titel(i)} entfernen">×</button></span>
        <input type="range" min="0" max="${N - oeffnungsMasse(o).b}" step="1" data-pos="${i}" aria-label="Position ${titel(i)}, Abstand vom linken Wandende">
        <span class="masse-wahl"><label class="mass">ab<input type="text" inputmode="decimal" data-ab="${i}" size="5" aria-label="Position ${titel(i)} in Metern vom linken Wandende"> m</label>${masseAuswahl(o, i)}</span>
        <p class="kollision" data-kollision hidden></p>
      </div>`).join("");
    liste.querySelectorAll("[data-pos]").forEach((el) => (el.oninput = () => {
      const i = +el.dataset.pos;
      zustand.oeffnungen[i].pos = +el.value; zustand.aktiv = i; bewegt = true; $("oeffnungHinweis").hidden = true; planen();
    }));
    // Position als Zahl (Feedback Felix 1.5): Meter vom linken Wandende, auf 12,5 cm gerundet.
    liste.querySelectorAll("[data-ab]").forEach((el) => (el.onchange = () => {
      const i = +el.dataset.ab, wert = parseFloat(String(el.value).replace(",", "."));
      if (!Number.isFinite(wert)) return;
      zustand.oeffnungen[i].pos = Math.max(0, Math.round(wert * 1000 / 125)); zustand.aktiv = i; bewegt = true; $("oeffnungHinweis").hidden = true;
      ereignis("oeffnung_position", { art: zustand.oeffnungen[i].art });
      planen();
    }));
    liste.querySelectorAll("[data-mass]").forEach((el) => (el.onchange = () => {
      const i = +el.dataset.i;
      zustand.oeffnungen[i][el.dataset.mass] = +el.value; zustand.aktiv = i; bewegt = true; $("oeffnungHinweis").hidden = true;
      ereignis("oeffnung_mass", { art: zustand.oeffnungen[i].art, [el.dataset.mass]: +el.value });
      planen();
    }));
    liste.querySelectorAll("[data-weg]").forEach((el) => (el.onclick = () => {
      zustand.oeffnungen.splice(+el.dataset.weg, 1); zustand.aktiv = -1; kollision = null; $("oeffnungHinweis").hidden = true;
      fokusNachEntfernen = true; offen = zustand.oeffnungen.length - 1; planen();
    }));
    liste.querySelectorAll("[data-auf]").forEach((el) => (el.onclick = () => { offen = +el.dataset.auf; planen(); }));
  }
  if (!zustand.oeffnungen[offen]) offen = zustand.oeffnungen.length - 1;
  zustand.oeffnungen.forEach((o, i) => {
    const zeile = liste.querySelector(`[data-i="${i}"]`);
    const res = r.oeffnungen[i], ms = oeffnungsMasse(o);
    zeile.classList.toggle("passt-nicht", !res);
    zeile.classList.toggle("zu", i !== offen);
    zeile.querySelector("[data-auf]").setAttribute("aria-expanded", String(i === offen));
    const zuHoch = ms.u + ms.h >= r.w.courses.filter((c) => !c.ausgleich).length;
    zeile.querySelector("[data-info]").textContent = res
      ? `${masseText(o)} · ab ${mRaster(res.g0 * 125)}`
      : zuHoch ? `${masseText(o)} · zu hoch für die Raumhöhe` : `${masseText(o)} · passt nicht in die Wand`;
    zeile.querySelectorAll("[data-mass]").forEach((el) => (el.value = ms[el.dataset.mass]));
    if (bewegt && i === zustand.aktiv) {
      const wunsch = Number.isFinite(o.pos) ? o.pos : null;
      const grund = wunsch !== null && (!res || res.g0 !== wunsch) && !zuHoch ? kollisionsGrund(r, i, wunsch) : null;
      kollision = grund
        ? { i, wunsch, gesetzt: res ? res.g0 : null, grund, x0: wunsch * 125, x1: (wunsch + ms.b) * 125, l0: ms.u, l1: ms.u + ms.h }
        : null;
    }
    const k = kollision && kollision.i === i ? kollision : null;
    const kz = zeile.querySelector("[data-kollision]");
    kz.hidden = !k;
    if (k) kz.textContent = `Ab ${mRaster(k.wunsch * 125)} geht nicht: ${k.grund}. ${k.gesetzt !== null ? `Gesetzt ab ${mRaster(k.gesetzt * 125)}.` : ""}`;
    const ab = zeile.querySelector("[data-ab]");
    if (res && document.activeElement !== ab) ab.value = de(res.g0 * 0.125, (res.g0 * 125) % 10 ? 3 : 2);
    const regler = zeile.querySelector("[data-pos]");
    regler.max = N - ms.b;
    if (res) {
      o.pos = res.g0;
      regler.value = res.g0;
      regler.setAttribute("aria-valuetext", `ab ${meter(res.g0 * 125)}`);
    }
  });
  bewegt = false;
  if (fokusNachEntfernen) {
    fokusNachEntfernen = false;
    (liste.querySelector(`[data-auf="${offen}"]`) || $("plusTuer")).focus();
  }
  if (kollision && !zustand.oeffnungen[kollision.i]) kollision = null;
  r.kollision = kollision;
  for (const art of ["tuer", "fenster"])
    $(art === "tuer" ? "plusTuer" : "plusFenster").disabled = zustand.oeffnungen.filter((o) => o.art === art).length >= OEFFNUNGEN[art].max;
}
function hinzufuegen(art) {
  if (zustand.oeffnungen.filter((o) => o.art === art).length >= OEFFNUNGEN[art].max) return;
  kollision = null; $("oeffnungHinweis").hidden = true;
  zustand.oeffnungen.push({ art, pos: null });
  zustand.aktiv = offen = zustand.oeffnungen.length - 1;
  ereignis("oeffnung", { art });
  const r = berechne(cfgAktuell());
  if (!r.oeffnungen[zustand.aktiv]) {
    zustand.oeffnungen.pop(); zustand.aktiv = -1;
    $("oeffnungHinweis").textContent = `Für ${art === "tuer" ? "eine weitere Tür" : "ein weiteres Fenster"} ist kein Platz mehr. Verlängern Sie die Wand oder verschieben Sie die anderen Öffnungen.`;
    $("oeffnungHinweis").hidden = false;
    return;
  }
  planen();
}
$("plusTuer").onclick = () => hinzufuegen("tuer");
$("plusFenster").onclick = () => hinzufuegen("fenster");

// Zur Auswahl stehen nur freigegebene Varianten; die übrigen bleiben für ältere Links rechenbar.
const FREI = (x) => x.freigegeben !== false;
$("fassaden").innerHTML = A.fassaden.filter(FREI).map((f) => `
  <button type="button" class="karte" data-wert="${f.id}" title="${esc(f.name)}">
    <span class="titel">${esc(f.karte || f.name)}</span>
    <span class="daten">${f.schichten.length ? `<span>${f.uk === "holz" ? "Holz-UK" : "Alu-UK"}</span><span>≈ ${f.flaechengewicht_kg_m2} kg/m²</span>` : "<span>Sichtmauerwerk</span>"}</span>
  </button>`).join("");
$("innen").innerHTML = A.innen.filter(FREI).map((f) => `<button type="button" data-wert="${f.id}">${esc(f.name)}</button>`).join("");

// ---------- Mini-Vorschau (Handy) ----------
// Solange die Eingaben im Bild sind und die Vorschau nicht, steht oben ein schmaler Streifen mit
// der 2D-Wand und den Kennwerten. Eingebettet (kompakt) nicht: Im iframe mit voller Höhe gäbe es
// kein „oben“, das mitläuft.
{
  const mobil = matchMedia("(max-width: 999px)");
  const sicht = { buehne: true, eingaben: false };
  const pruefen = () => {
    const an = mobil.matches && !document.documentElement.classList.contains("kompakt") && !sicht.buehne && sicht.eingaben;
    if (an === !$("mini").hidden) return;
    $("mini").hidden = !an;
    if (an && ergebnis) zeichne($("miniBild"), ergebnis);
  };
  const io = new IntersectionObserver((eintraege) => {
    for (const e of eintraege) sicht[e.target.classList.contains("buehne") ? "buehne" : "eingaben"] = e.isIntersecting;
    pruefen();
  }, { rootMargin: "-90px 0px 0px 0px" });
  io.observe(document.querySelector(".buehne"));
  io.observe(document.querySelector(".eingaben"));
  mobil.addEventListener("change", pruefen);
  $("mini").onclick = () => document.querySelector(".buehne").scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------- Ansicht ----------
const ebenen = { steine: true, spann: true, verbinder: true, fassade: true, innen: true };
const EBENEN_NAMEN = { steine: "Steine", spann: "Spannsystem", verbinder: "Verbinder", fassade: "Fassade", innen: "Innen" };
function ebenenZeichnen() {
  // Einmal bauen, danach nur aria-pressed umschalten: so bleibt der Tastaturfokus auf dem Knopf.
  $("ebenen").innerHTML = Object.keys(ebenen).map((k) => `<button type="button" data-wert="${k}" aria-pressed="${ebenen[k]}">${EBENEN_NAMEN[k]}</button>`).join("");
  $("ebenen").querySelectorAll("button").forEach((b) => (b.onclick = () => {
    ebenen[b.dataset.wert] = !ebenen[b.dataset.wert];
    b.setAttribute("aria-pressed", String(ebenen[b.dataset.wert]));
    modell?.setze({ ebenen });
  }));
}
ebenenZeichnen();

const ANSICHT_TABS = ["tab3d", "tabAussen", "tabInnen", "tabSchnitt"];
function ansicht(a) {
  zustand.ansicht = a;
  for (const id of ANSICHT_TABS) {
    const an = $(id).dataset.ansicht === a;
    $(id).setAttribute("aria-selected", String(an));
    $(id).tabIndex = an ? 0 : -1;
  }
  $("ansicht3d").hidden = a !== "3d";
  $("ansicht2d").hidden = a !== "aussen" && a !== "innen";
  $("ansichtSchnitt").hidden = a !== "schnitt";
  if (a === "aussen" || a === "innen") {
    $("ansicht2d").setAttribute("aria-labelledby", a === "innen" ? "tabInnen" : "tabAussen");
    zeichnen2d();
  }
  if (a === "schnitt") zeichnenSchnitt();
  // Kennwert-Zeile und Hinweise direkt unter das sichtbare Bild, vor die Bedienelemente.
  (a === "3d" ? $("ansicht3d").querySelector(".viewer") : a === "schnitt" ? $("schnitt") : $("zeichnung")).after($("kennzeile"), $("hinweise"));
}
function zeichnenSchnitt() {
  if (ergebnis && zustand.ansicht === "schnitt") zeichneSchnitt($("schnitt"), ergebnis, gewaehltInnen, A.materialien);
}
/** 2D-Ansicht der gewählten Seite; innen mit den Verbindern der Innenseite (falls es welche gibt). */
function zeichnen2d() {
  if (!ergebnis || (zustand.ansicht !== "aussen" && zustand.ansicht !== "innen")) return;
  const seite = zustand.ansicht === "innen" ? "innen" : "aussen";
  zeichne($("zeichnung"), ergebnis, { seite, minHoehe: 200 });
  const n = (seite === "innen" ? ergebnis.ia : ergebnis.fa)?.punkte?.length || 0;
  $("legendePunkt").hidden = !n;
  $("legendePunktText").textContent = seite === "innen" ? "Verbinder innen" : "Verbinder Fassade";
}
function infoTab(b) {
  document.querySelectorAll("#infoTabs [data-tab]").forEach((x) => { x.setAttribute("aria-selected", String(x === b)); x.tabIndex = x === b ? 0 : -1; });
  document.querySelectorAll(".info[data-panel]").forEach((el) => (el.hidden = el.dataset.panel !== b.dataset.tab));
  ereignis("info", { tab: b.dataset.tab });
}
document.querySelectorAll("#infoTabs [data-tab]").forEach((b) => (b.onclick = () => infoTab(b)));
// Pfeiltasten, Pos1 und Ende wechseln in Tablisten den Reiter (WAI-ARIA Tabs).
document.querySelectorAll("[role=tablist]").forEach((liste) => liste.addEventListener("keydown", (e) => {
  const tabs = [...liste.querySelectorAll("[role=tab]")];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const j = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (j === undefined) return;
  e.preventDefault();
  const ziel = tabs[(j + tabs.length) % tabs.length];
  ziel.focus(); ziel.click();
}));
for (const id of ANSICHT_TABS) $(id).onclick = () => { ansicht($(id).dataset.ansicht); ereignis("ansicht", { ansicht: $(id).dataset.ansicht }); };
// Vollbild für breite Wände (Feedback Felix 1.2): Die Vorschau samt Reitern füllt das Fenster
// (CSS-Klasse, geht überall, auch auf dem iPhone); wo der Browser es erlaubt, zusätzlich echtes Vollbild.
const buehne = document.querySelector(".buehne");
function vollbild(an) {
  buehne.classList.toggle("vollbild-an", an);
  document.documentElement.classList.toggle("vollbild-offen", an);
  $("vollbild").setAttribute("aria-pressed", String(an));
  $("vollbild").textContent = an ? "Vollbild beenden" : "Vollbild";
  if (an && document.fullscreenEnabled && !document.fullscreenElement) buehne.requestFullscreen?.().catch(() => {});
  if (!an && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (an) ereignis("vollbild");
}
// Eingebettet ohne allow="fullscreen" füllte die Ebene nur den (sehr hohen) iframe: dann kein Knopf.
if (window.self !== window.top && !document.fullscreenEnabled) $("vollbild").hidden = true;
$("vollbild").onclick = () => vollbild(!buehne.classList.contains("vollbild-an"));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && buehne.classList.contains("vollbild-an")) vollbild(false); });
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && buehne.classList.contains("vollbild-an")) vollbild(false); });
$("ansicht3d").querySelector(".viewer").after($("kennzeile"), $("hinweise"));
document.querySelectorAll("[data-blick]").forEach((b) => (b.onclick = () => modell?.blick(b.dataset.blick)));

$("faechern").oninput = (e) => {
  modell?.setze({ faechern: +e.target.value / 100 });
  e.target.setAttribute("aria-valuetext", +e.target.value ? `${e.target.value} % aufgefächert` : "geschlossen");
};
// Der Bedienhinweis über dem Modell verschwindet nach dem ersten Drehen oder Zoomen.
const hinweisWeg = () => {
  $("viewerHinweis").hidden = true;
  ["pointerdown", "wheel", "touchstart"].forEach((t) => $("canvas3d").removeEventListener(t, hinweisWeg));
};
["pointerdown", "wheel", "touchstart"].forEach((t) => $("canvas3d").addEventListener(t, hinweisWeg, { passive: true }));
$("gestuft").onclick = () => {
  const an = $("gestuft").getAttribute("aria-pressed") !== "true";
  $("gestuft").setAttribute("aria-pressed", String(an));
  modell?.setze({ gestuft: an });
};
let rueckbauGemeldet = false;
$("rueckbau").oninput = (e) => {
  const t = +e.target.value / 100;
  modell?.setze({ rueckbau: t });
  rueckbauText(t);
  if (t > 0.95 && !rueckbauGemeldet) { rueckbauGemeldet = true; ereignis("rueckbau_angesehen"); }
};
const zwischenpunkte = (w) => wirksameZwischenpunkte(w).length;
function rueckbauText(t) {
  const k = ergebnis?.kennzahlen;
  const fass = A.fassaden.find((f) => f.id === zustand.fassade) || A.fassaden[0];
  let schritt, text;
  if (t === 0) { schritt = ""; text = "Schieben Sie den Regler: So wird die Wand zerstörungsfrei zurückgebaut."; }
  else if (t < 0.36) { schritt = "Schritt 1 von 3"; text = `Ausbau lösen: ${fass.rueckbau || "Innenausbau an den Verbindern lösen."} Die Verbinder kommen aus den Verbindernuten, die Steine bleiben unbeschädigt.`; }
  else if (t < 0.6) { schritt = "Schritt 2 von 3"; text = `Vorspannung lösen: Die Muttern werden geöffnet, ${k?.gewindestangen ?? ""} Gewindestangen werden aus den Kammern gezogen.`; }
  else { schritt = "Schritt 3 von 3"; text = `Lage für Lage auf Paletten${ergebnis && zwischenpunkte(ergebnis.w) ? `, die ${zwischenpunkte(ergebnis.w)} Einlegebleche kommen mit heraus` : ""}; am Ende liegen nur noch die Bodenbleche. Mindestens 90 % der ${k?.steine ?? ""} Steine lassen sich wieder einsetzen. Das Gebäude wird zum Bauteillager.`; }
  $("rueckbauSchritt").textContent = schritt;
  $("rueckbau").setAttribute("aria-valuetext", schritt || "Wand vollständig");
  $("rueckbauText").textContent = text;
}

// ---------- Rechnen und Darstellen ----------
let geplant = 0;
function planen() { if (!geplant) geplant = requestAnimationFrame(() => { geplant = 0; aktualisieren(); }); }
// Das 3D-Modell wird beim Ziehen eines Reglers erst nach einer kurzen Pause neu aufgebaut.
let modellTimer = 0;
function modellAktualisieren(r, fassade, innen) {
  clearTimeout(modellTimer);
  modellTimer = setTimeout(() => modell?.aktualisiere(r, fassade, innen, A.materialien), 120);
}

function aktualisieren() {
  const { roh, innen, ziel, verbinder, waerme: wcfg } = aufbauWahl(A, zustand, { nurFreigegeben: true });
  gewaehltInnen = innen;
  ergebnis = berechne({ ...zustand, fassade: roh, innen, waerme: wcfg, verbinder });
  const r = ergebnis, k = r.kennzahlen, fassade = r.fassade;

  $("laengeWert").textContent = m(k.laenge_mm, 3).replace(/0 m$/, " m");
  $("hoeheWert").textContent = m(k.wandhoehe_mm);
  $("hoeheText").textContent = `${k.lagen} volle Lagen à 20 cm`;
  $("laenge").setAttribute("aria-valuetext", meter(k.laenge_mm));
  $("hoehe").setAttribute("aria-valuetext", `${meter(k.wandhoehe_mm)}, ${k.lagen} Lagen`);
  pills($("fassaden"), fassade.id, (v) => {
    zustand.fassade = v; ereignis("fassade_gewaehlt", { fassade: v });
    // Einlagige Holz-UK braucht die verputzte Innenseite (wie aufbauWahl).
    const f = A.fassaden.find((x) => x.id === v), i = A.innen.find((x) => x.id === zustand.innen);
    const putz = A.innen.find((x) => x.id === STANDARD.innen && x.luftdicht);
    if (f?.nur_mit_luftdichter_innenseite && !i?.luftdicht && putz) {
      zustand.innen = putz.id;
      wahlHinweis(`„${f.karte || f.name}“ gibt es nur mit luftdichter Innenseite. Die Innenseite ist auf „${putz.name}“ umgestellt: Der Putz ist die luftdichte Ebene.`);
    }
    planen();
  });
  pills($("innen"), innen.id, (v) => {
    zustand.innen = v; ereignis("innen_gewaehlt", { innen: v });
    // Umgekehrt: Wer die nicht luftdichte Innenseite wählt, bekommt die zweilagige Fassade (ersatz).
    const f = A.fassaden.find((x) => x.id === zustand.fassade), i = A.innen.find((x) => x.id === v);
    const ersatz = f?.nur_mit_luftdichter_innenseite && !i?.luftdicht && A.fassaden.find((x) => x.id === f.ersatz);
    if (ersatz) { zustand.fassade = ersatz.id; wahlHinweis(`„${f.karte || f.name}“ gibt es nur mit luftdichter Innenseite. Mit „${i.name}“ zeigt die Wand „${ersatz.karte || ersatz.name}“.`); }
    planen();
  });
  $("fassadeText").textContent = fassade.kurz;
  $("innenText").textContent = innen.kurz;

  oeffnungenZeichnen(r);

  $("masse").textContent = `${mRaster(k.laenge_mm)} × ${m(k.wandhoehe_mm)}`;
  // Die wichtigsten Kennwerte direkt unter dem Bild (Review 12.11.: die Kacheln liegen unter dem Falz).
  const kenn = [`${k.steine} Steine`, `${Number.isInteger(k.dicke_gesamt_mm) ? k.dicke_gesamt_mm : de(k.dicke_gesamt_mm, 1)} mm dick`,
    ...(r.waerme?.U ? [`U ${de(r.waerme.U, 3)} W/(m²K)`] : []), `${de(k.gewicht_rohwand_kg / 1000, 1)} t`];
  $("kennzeile").innerHTML = kenn.map((t) => `<span>${t}</span>`).join("");
  $("miniKenn").textContent = `${mRaster(k.laenge_mm)} × ${m(k.wandhoehe_mm)} · ${kenn.join(" · ")}`;
  if (!$("mini").hidden) zeichne($("miniBild"), r);

  $("kacheln").innerHTML = kachelnHtml(r, { kurz: true });
  // Der aufgeklappte Rechenweg bleibt beim Neuzeichnen offen.
  const rechenwegOffen = !!$("waerme").querySelector("details[open]");
  $("waerme").innerHTML = waermeHtml(r, innen, A, ziel.id, { rechenweg: "einklappen" });
  if (rechenwegOffen) $("waerme").querySelector("details")?.setAttribute("open", "");
  teile = stueckliste(r, fassade, innen);
  $("stuecklisteKurz").innerHTML = stuecklisteKurzHtml(teile, r);
  $("stueckliste").innerHTML = stuecklisteHtml(teile, A.materialien);
  $("regeln").innerHTML = regelnHtml(r, innen, true, { kurz: true });
  $("verwendbarkeit").textContent = verwendbarkeitText(r);
  // Hinweise zum Link gelten, bis eine andere Variante gewählt wird (das Nachladen des 3D-Modells zeichnet neu).
  if (!linkHinweise) linkHinweise = {
    wahl: wahlKennung(),
    texte: [
      ...zustand.umgestellt.map(([alt, neu]) => `„${alt.name}“ bietet der Konfigurator nicht mehr an. Die Wand zeigt stattdessen „${neu.name}“.`),
      ...(zustand.ersetzt.length ? ["Der Link enthielt eine Variante, die der Konfigurator derzeit nicht anbietet. Sie wurde durch die Voreinstellung ersetzt."] : []),
      ...(zustand.innenAngepasst ? [`„${roh.karte || roh.name}“ gibt es nur mit luftdichter Innenseite. Die Innenseite ist auf „${zustand.innenAngepasst[1].name}“ umgestellt.`] : []),
    ],
  };
  if (linkHinweise.wahl === wahlKennung()) r.hinweise.unshift(...linkHinweise.texte);
  if (r.kollision) r.hinweise.unshift(`Öffnung kollidiert: ${r.kollision.grund}. Rot markiert ist die gewünschte Lage.`);
  // Nur bei Änderung schreiben: der Bereich ist aria-live und würde sonst bei jedem Reglerschritt neu angesagt.
  const hinweisHtml = hinweiseBuehne(r.hinweise);
  if (hinweisHtml !== letzteHinweise) { $("hinweise").innerHTML = hinweisHtml; letzteHinweise = hinweisHtml; }

  zeichnen2d();
  zeichnenSchnitt();
  if (!$("anfrage").hidden && $("anfrageBild")) anfrageVorschau();
  modellAktualisieren(r, fassade, innen);
  rueckbauText(+$("rueckbau").value / 100);

  merken(urlParameter(zustand, r));
}

// URL und gespeicherter Stand: entprellt (beim Ziehen eines Reglers nicht bei jedem Schritt;
// Safari wirft sonst ab etwa 100 replaceState-Aufrufen) und abgesichert.
let merkTimer = 0;
function merken(parameter) {
  clearTimeout(merkTimer);
  merkTimer = setTimeout(() => {
    try {
      const p = new URLSearchParams(location.search);
      Object.entries(parameter).forEach(([a, b]) => p.set(a, b));
      p.delete("p");
      history.replaceState(null, "", `?${p}`);
    } catch { /* URL bleibt beim letzten Stand */ }
    try { speicher.schreiben(parameter); } catch { /* ohne Speicher weiter */ }
  }, 300);
}

// Zurücksetzen: gespeicherten Stand löschen und ohne Konfigurationsparameter neu laden.
$("zuruecksetzen").onclick = () => {
  speicher.loeschen();
  const p = new URLSearchParams(location.search);
  for (const k of [...KONFIG_PARAMETER, "p"]) p.delete(k);
  ereignis("zuruecksetzen");
  location.replace(`${location.pathname}${p.size ? `?${p}` : ""}`);
};

let teile = [];
$("csv").onclick = () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + alsCsv(teile)], { type: "text/csv;charset=utf-8" }));
  a.download = "SEMBLA-Stueckliste.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  ereignis("stueckliste_csv");
};

// ---------- Hinweise unter der Vorschau ----------
// Warnungen zuerst und farbig, Informationen dezent. Ein Hinweis steht offen, weitere klappen auf,
// damit die Vorschau nicht nach unten wegrutscht. Das Datenblatt zeigt weiter alle als Liste.
const INFO = /Planungsteam|bietet der Konfigurator nicht mehr an|durch die Voreinstellung ersetzt/;
function hinweiseBuehne(texte) {
  if (!texte.length) return "";
  const sortiert = [...texte].sort((a, b) => INFO.test(a) - INFO.test(b));
  const li = (t) => `<li class="${INFO.test(t) ? "info" : "warnung"}"><span>${t}</span></li>`;
  const [erster, ...rest] = sortiert;
  const offen = $("hinweise").querySelector("details[open]") ? " open" : "";
  return `<ul class="hinweisliste">${li(erster)}</ul>`
    + (rest.length ? `<details class="weitere-hinweise"${offen}><summary>${rest.length} weitere${rest.length === 1 ? "r" : ""} Hinweis${rest.length === 1 ? "" : "e"}</summary><ul class="hinweisliste">${rest.map(li).join("")}</ul></details>` : "");
}

// ---------- Formular ----------
// Terminbuchung: HubSpot-Terminseite (30 Min., Teams) im neuen Tab.
$("ctaTermin").onclick = () => ereignis("cta", { anlass: "termin" });
$("fassadeAnfragen").onclick = () => formularOeffnen("fassadensystem", `Fassadensystem anfragen · ${zusammenfassung(cfgAktuell(), ergebnis)}`);
datenblattAnfrage({
  formular: $("anfrage"),
  knopf: $("ctaDatenblatt"),
  daten: () => ({ zusammenfassung: zusammenfassung(cfgAktuell(), ergebnis), link: datenblattLink() }),
  beimOeffnen: anfrageVorschau,
});
function anfrageVorschau() {
  zeichne($("anfrageBild"), ergebnis);
  $("anfrageZusammenfassung").textContent = zusammenfassung(cfgAktuell(), ergebnis);
}
function datenblattLink() {
  const u = new URL("datenblatt.html", location.href);
  Object.entries(datenblattParameter(zustand, ergebnis)).forEach(([a, b]) => u.searchParams.set(a, b));
  return u.href;
}
function cfgAktuell() {
  return { ...zustand, fassade: ergebnis.fassade, innen: A.innen.find((f) => f.id === zustand.innen) };
}

aktualisieren();
hoeheMelden();
