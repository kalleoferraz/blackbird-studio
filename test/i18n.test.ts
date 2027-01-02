import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { areas, dictionary, textsInCode } from '../scripts/i18n-check.ts';
import { TRANSLATED as LANGUAGES, placeholders } from '../src/shared/app-locales.ts';
import { inSentence, setLocale, startLocale, tr, trd, trx } from '../web/src/i18n.ts';

afterEach(() => setLocale('en'));

describe('the texts of the interface', () => {
  const code = textsInCode();
  for (const l of LANGUAGES) {
    const d = dictionary(l);
    it(`${l}: every text of the code is there`, () => {
      assert.ok(code.size > 1900, String(code.size));
      assert.deepEqual([...code].filter((t) => !d.app[t]), []);
    });
    it(`${l}: the same texts and placeholders as the others`, () => {
      const first = dictionary(LANGUAGES[0]);
      for (const part of ['app', 'server'] as const) {
        assert.deepEqual(Object.keys(d[part]), Object.keys(first[part]));
        assert.deepEqual(Object.entries(d[part]).filter(([en, t]) => !t.trim() || placeholders(en) !== placeholders(t)), []);
      }
    });
  }
});

describe('the table of the admin', () => {
  it('has every text once, and the names of its views and panels are texts too', () => {
    const d = dictionary('es'), all = areas();
    for (const part of ['app', 'server'] as const) assert.deepEqual(all.filter((a) => a[2] === part).flatMap((a) => a[3]).sort(), Object.keys(d[part]).sort());
    assert.deepEqual(all.flatMap((a) => [a[0], a[1]]).filter((n) => !d.app[n]), []);
  });
});

describe('saying a text', () => {
  it('fills in, in any order, and falls back to English', () => {
    assert.equal(tr('{0} of {1}', 2, 5), '2 of 5');
    assert.equal(tr('Open##undecided'), 'Open');
    setLocale('de', { app: { 'Use for {0}': 'Für {0} verwenden', 'Open##undecided': 'Offen', Open: 'Öffnen' }, server: {} });
    assert.equal(tr('Use for {0}', 'Ana {1}'), 'Für Ana {1} verwenden');
    assert.equal(tr('Open##undecided'), 'Offen');
    assert.equal(tr('Open'), 'Öffnen');
    assert.equal(tr('Not there {0}', 1), 'Not there 1');
    assert.equal(inSentence('Autor'), 'Autor');
    assert.equal((trx('Use for {0}', 'Ana') as unknown[]).length, 3);
  });
  it('finds a message of the server by its form', () => {
    setLocale('pt', dictionary('pt'));
    assert.equal(trd('The password is wrong.'), 'A senha está incorreta.');
    assert.equal(trd('Move cue “Who goes there?”'), 'Mover deixa “Who goes there?”');
    assert.equal(trd('Move 3 cues'), 'Mover 3 deixas');
    assert.equal(trd('OpenAI does not accept the API key. OpenAI says: bad key'), 'OpenAI não aceita a chave de API. OpenAI diz: bad key');
    assert.equal(trd('ElevenLabs took too long (generating speech).'), 'O ElevenLabs demorou demais (gerar fala).');
    assert.equal(trd('Something nobody wrote'), 'Something nobody wrote');
  });
  it('starts in the kept language, else the browser’s, else English', () => {
    assert.equal(startLocale('de', ['pt-BR']), 'de');
    assert.equal(startLocale(null, ['fr-FR', 'pt-BR']), 'pt');
    assert.equal(startLocale('xx', ['fr']), 'en');
  });
});
