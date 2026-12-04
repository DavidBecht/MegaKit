/* Code-Editor fuer megasim-web (CodeMirror 6, Sprache C). bau.py buendelt diese Datei mit esbuild
   zu window.MEGASIM_EDITOR und setzt sie in megasim-web.html ein.

   MEGASIM_EDITOR.erstellen(eltern, {
       text, label, aendern(text),
       vorschlag(code, zeile, spalte) -> Promise<[[name, typ, detail, info]]>,     z. B. MEGASIM.vorschlag
       signatur(code, zeile, spalte)  -> Promise<{name, params, aktiv, beschreibung, info}|null>,  MEGASIM.signatur
       hilfe(name) -> {n, s, b, h} | null                                          Hinweis beim Zeigen auf einen Namen
   }) -> { text(), setzen(text), fokus(), fehler([{zeile, text}]), neu(text, nurLesen), zeigen(zustand), aktuell(), ansicht }

   Die Schnittstelle von vorschlag und signatur ist dieselbe wie im Python-Editor von SMUE. */
import { EditorState, StateField, StateEffect } from '@codemirror/state';
import { EditorView, ViewPlugin, showTooltip, hoverTooltip, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { syntaxHighlighting, HighlightStyle, indentUnit, indentOnInput, bracketMatching } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, acceptCompletion } from '@codemirror/autocomplete';
import { linter, setDiagnostics, lintGutter } from '@codemirror/lint';
import { cpp } from '@codemirror/lang-cpp';
import { tags as t } from '@lezer/highlight';

/* Farben wie in VS Code (Dark+) */
const farben = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier, t.definitionKeyword], color: '#c586c0' },
  { tag: [t.typeName, t.standard(t.typeName)], color: '#4ec9b0' },
  { tag: [t.string, t.special(t.string), t.character], color: '#ce9178' },
  { tag: [t.number, t.bool, t.null], color: '#b5cea8' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6a9955', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.definition(t.variableName))], color: '#dcdcaa' },
  { tag: [t.processingInstruction, t.meta], color: '#c586c0' },
  { tag: t.macroName, color: '#569cd6' },
  { tag: [t.propertyName], color: '#9cdcfe' },
  { tag: t.variableName, color: '#9cdcfe' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#d4d4d4' }
]);

const aussehen = EditorView.theme({
  '&': { backgroundColor: '#0e0e0e', color: '#d4d4d4', fontSize: '13px', border: '1px solid #2c2c2c', borderRadius: '4px' },
  '&.cm-focused': { outline: '1px solid #1e50dc' },
  '.cm-scroller': { fontFamily: 'Consolas, ui-monospace, monospace', lineHeight: '1.45' },
  '.cm-content': { caretColor: '#fff' },
  '.cm-gutters': { backgroundColor: '#0e0e0e', color: '#5a5a5a', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: '#ffffff0a' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: '#264f78 !important' },
  '.cm-cursor': { borderLeftColor: '#fff' },
  '.cm-matchingBracket': { backgroundColor: '#ffffff1f', outline: '1px solid #888' },
  '.cm-tooltip': { backgroundColor: '#252526', color: '#d4d4d4', border: '1px solid #454545', borderRadius: '4px' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#04395e', color: '#fff' },
  '.cm-completionDetail': { color: '#9a9a9a', fontStyle: 'normal', marginLeft: '1em' },
  '.cm-completionInfo': { maxWidth: '360px', whiteSpace: 'pre-wrap', padding: '6px 9px' },
  '.cm-signatur, .cm-hilfe': { padding: '5px 9px', fontFamily: 'Consolas, ui-monospace, monospace', fontSize: '12.5px', maxWidth: '560px' },
  '.cm-signatur b': { color: '#fff', textDecoration: 'underline' },
  '.cm-signatur .text, .cm-hilfe .text': { fontFamily: 'system-ui, sans-serif', color: '#b8b8b8', marginTop: '3px', whiteSpace: 'normal' },
  '.cm-diagnostic-error': { borderLeft: '3px solid #ff6b6b' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy #ff6b6b' }
}, { dark: true });

function quelle(vorschlag) {
  return async (ctx) => {
    const wort = ctx.matchBefore(/[\w./]*/), vor = ctx.state.sliceDoc(Math.max(0, wort.from - 2), wort.from);
    const ausloeser = /(\.|->|#|<|")$/.test(vor);
    if (!ctx.explicit && !ausloeser && wort.from === wort.to) return null;
    const zeile = ctx.state.doc.lineAt(ctx.pos);
    let liste;
    try { liste = await vorschlag(ctx.state.doc.toString(), zeile.number, ctx.pos - zeile.from); } catch (e) { return null; }
    if (ctx.aborted || !liste || !liste.length) return null;
    const imInclude = /^\s*#\s*include\s*[<"]/.test(zeile.text);
    const von = imInclude ? wort.from : ctx.matchBefore(/\w*/).from;
    return {
      from: von, validFor: imInclude ? /^[\w./]*$/ : /^\w*$/,
      options: liste.map(([name, typ, detail, info]) => ({
        label: name, type: typ, detail: detail && detail !== name ? kurz(detail, name) : undefined,
        info: info || undefined,
        boost: name.startsWith('_') && name !== '_delay_ms' ? -50 : 0
      }))
    };
  };
}
/* Aus "void display_draw_rect(uint8_t x, ...)" wird "(uint8_t x, ...)", aus "#define X 8" wird "8" */
function kurz(detail, name) {
  const i = detail.indexOf(name + '(');
  if (i >= 0) return detail.slice(i + name.length);
  const d = /^#define\s+\w+\s+(.*)$/.exec(detail);
  return d ? d[1] : detail.replace(name, '').replace(/^\s*=\s*/, '= ').trim();
}

/* Parameterhilfe: steht der Cursor in den Klammern eines Aufrufs, zeigt ein Hinweis darueber die Parameter */
const sigSetzen = StateEffect.define();
const sigFeld = StateField.define({
  create: () => null,
  update(wert, tr) {
    for (const e of tr.effects) if (e.is(sigSetzen)) wert = e.value;
    if (wert && tr.docChanged) wert = Object.assign({}, wert, { pos: tr.changes.mapPos(wert.pos) });
    return wert;
  },
  provide: (feld) => showTooltip.compute([feld], (state) => {
    const w = state.field(feld);
    if (!w) return null;
    return { pos: w.pos, above: true, create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-signatur';
      dom.setAttribute('role', 'status');
      dom.append(w.s.name + '(');
      w.s.params.forEach((p, i) => {
        if (i) dom.append(', ');
        const teil = document.createElement(i === w.s.aktiv ? 'b' : 'span');
        teil.textContent = p;
        dom.append(teil);
      });
      dom.append(')');
      const text = (w.s.beschreibung && w.s.beschreibung[w.s.aktiv]) || w.s.info;
      if (text) { const d = document.createElement('div'); d.className = 'text'; d.textContent = text; dom.append(d); }
      return { dom };
    } };
  })
});
function sigHilfe(frage) {
  return [sigFeld, ViewPlugin.fromClass(class {
    constructor(view) { this.view = view; this.uhr = null; this.nr = 0; }
    update(u) {
      if (!u.docChanged && !u.selectionSet && !u.focusChanged) return;
      const st = u.state, pos = st.selection.main.head, nr = ++this.nr;
      clearTimeout(this.uhr);
      if (!u.view.hasFocus) { if (st.field(sigFeld)) setTimeout(() => { if (nr === this.nr) this.view.dispatch({ effects: sigSetzen.of(null) }); }, 0); return; }
      this.uhr = setTimeout(async () => {
        const zeile = st.doc.lineAt(pos);
        let s = null;
        try { s = await frage(st.doc.toString(), zeile.number, pos - zeile.from); } catch (e) { s = null; }
        if (nr !== this.nr) return;
        this.view.dispatch({ effects: sigSetzen.of(s && s.name && Array.isArray(s.params) ? { pos, s } : null) });
      }, 120);
    }
    destroy() { clearTimeout(this.uhr); this.nr++; }
  }), keymap.of([{ key: 'Escape', run: (v) => { if (!v.state.field(sigFeld)) return false; v.dispatch({ effects: sigSetzen.of(null) }); return true; } }])];
}

/* Zeigt man mit der Maus auf einen bekannten Namen, erscheinen Signatur und Kurzbeschreibung */
function hilfeHover(hilfe) {
  return hoverTooltip((view, pos) => {
    const zeile = view.state.doc.lineAt(pos), i = pos - zeile.from;
    let a = i, b = i;
    while (a > 0 && /\w/.test(zeile.text[a - 1])) a--;
    while (b < zeile.text.length && /\w/.test(zeile.text[b])) b++;
    if (a === b) return null;
    const e = hilfe(zeile.text.slice(a, b));
    if (!e || (!e.s && !e.b)) return null;
    return { pos: zeile.from + a, end: zeile.from + b, above: true, create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-hilfe';
      dom.textContent = e.s || e.n;
      const inc = e.h ? '#include ' + (e.h.startsWith('megalib/') ? '"' + e.h + '"' : '<' + e.h + '>') : '';
      const text = [e.b, inc].filter(Boolean).join('  ·  ');
      if (text) { const d = document.createElement('div'); d.className = 'text'; d.textContent = text; dom.append(d); }
      return { dom };
    } };
  }, { hoverTime: 350 });
}

export function erstellen(eltern, o) {
  const teile = [
    lineNumbers(), highlightActiveLineGutter(), drawSelection(), highlightActiveLine(), bracketMatching(),
    cpp(), syntaxHighlighting(farben), aussehen, indentUnit.of('    '), EditorState.tabSize.of(4),
    history(), closeBrackets(), indentOnInput(), linter(null), lintGutter(),
    EditorView.contentAttributes.of({ 'aria-label': o.label || 'Code', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', translate: 'no' })
  ];
  if (o.vorschlag) teile.push(autocompletion({ override: [quelle(o.vorschlag)], icons: true, activateOnTypingDelay: 60 }));
  if (o.signatur) teile.push(sigHilfe(o.signatur));
  if (o.hilfe) teile.push(hilfeHover(o.hilfe));
  teile.push(keymap.of([{ key: 'Tab', run: acceptCompletion }, ...closeBracketsKeymap, ...(o.vorschlag ? completionKeymap : []), ...historyKeymap, indentWithTab, ...defaultKeymap]));
  teile.push(EditorView.updateListener.of((u) => { if (u.docChanged && o.aendern) o.aendern(u.state.doc.toString()); }));
  if (o.nurLesen) teile.push(EditorState.readOnly.of(true));
  const zustand = (text, nurLesen) => EditorState.create({ doc: text || '', extensions: nurLesen ? teile.concat(EditorState.readOnly.of(true)) : teile });
  const ansicht = new EditorView({ parent: eltern, state: zustand(o.text) });
  return {
    ansicht,
    text: () => ansicht.state.doc.toString(),
    setzen: (text) => ansicht.dispatch({ changes: { from: 0, to: ansicht.state.doc.length, insert: text } }),
    fokus: () => ansicht.focus(),
    /* Mehrere Dateien: je Datei ein eigener Zustand (Text, Rueckgaengig, Cursor).
       neu(text, nurLesen) legt einen an, zeigen(z) zeigt ihn, aktuell() liefert den gezeigten */
    neu: zustand,
    zeigen: (z) => ansicht.setState(z),
    aktuell: () => ansicht.state,
    /* Cursor an den Anfang der Zeile setzen und sie in die Mitte holen */
    gehe: (zeile) => {
      const doc = ansicht.state.doc, z = doc.line(Math.max(1, Math.min(doc.lines, zeile)));
      ansicht.dispatch({ selection: { anchor: z.from }, effects: EditorView.scrollIntoView(z.from, { y: 'center' }) });
    },
    /* Fehler des Compilers als rote Wellenlinie unter der Zeile; [] loescht sie */
    fehler: (liste) => {
      const doc = ansicht.state.doc;
      const diag = (liste || []).filter((f) => f.zeile >= 1 && f.zeile <= doc.lines).map((f) => {
        const z = doc.line(f.zeile), einzug = z.text.length - z.text.trimStart().length;
        return { from: z.from + einzug, to: Math.max(z.from + einzug, z.to), severity: f.warnung ? 'warning' : 'error', message: f.text };
      });
      ansicht.dispatch(setDiagnostics(ansicht.state, diag));
    }
  };
}
