import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import i18n from '../i18n.js';
const { DICTIONARY, getInitialLanguage, normalizeLanguage } = i18n;
describe('GOLIATH bilingual UI contract', () => {
  it('keeps EN and TR dictionaries complete and distinct', () => { assert.deepEqual(Object.keys(DICTIONARY.en).sort(), Object.keys(DICTIONARY.tr).sort()); assert.ok(Object.keys(DICTIONARY.en).length >= 20); assert.notEqual(DICTIONARY.en.title, DICTIONARY.tr.title); });
  it('honors URL language, persistence, and safe fallback', () => { const storage = { getItem: () => 'en' }; assert.equal(getInitialLanguage({ search: '?lang=tr' }, storage), 'tr'); assert.equal(getInitialLanguage({ search: '' }, storage), 'en'); assert.equal(getInitialLanguage({ search: '?lang=xx' }, { getItem: () => null }), 'tr'); assert.equal(normalizeLanguage('xx'), 'tr'); assert.equal(normalizeLanguage('en'), 'en'); });
});
