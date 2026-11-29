/**
 * "Ready to run ads: n of 6" (CP-A1): the six steps come from STORED facts only, and a step with no stored fact is "unchecked", never done.
 * Pure: `setupSteps` and `readinessOf` over a settings object and a stored health.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EMPTY_HEALTH, PAGE_SCOPES, readinessOf, setupSteps, type AccountSnapshot, type AdsHealth, type AdsSettings } from './settings.js';

const SETTINGS = { adAccountId: '123', maxDailyBudget: 5, monthlyCap: 5 } as unknown as AdsSettings;
const ACCOUNT: AccountSnapshot = {
    name: 'Acc', currency: 'USD', timezone: 'Europe/Test', timezoneOffsetHours: 3, status: 1, statusLabel: 'active', disableReason: null,
    hasPaymentMethod: true, isPrepay: false, spendCap: null, amountSpent: 0, minDailyBudget: 1, billingUrl: '', adsManagerUrl: '', syncedAt: '2026-11-01T00:00:00.000Z',
};
const ALL_SCOPES = ['ads_management', 'ads_read', 'business_management', ...PAGE_SCOPES];

const health = (over: Partial<AdsHealth> = {}): AdsHealth => ({ ...structuredClone(EMPTY_HEALTH), ...over, token: { ...EMPTY_HEALTH.token, ...(over.token ?? {}) } });
const states = (settings: AdsSettings, tokenSet: boolean, h: AdsHealth) => Object.fromEntries(setupSteps(settings, tokenSet, h).map((s) => [s.id, s.state]));

const READY = health({
    account: ACCOUNT,
    token: { health: 'ok', checkedAt: '2026-11-01T00:00:00.000Z', scopes: ALL_SCOPES, missingScopes: [] },
    assets: { adAccounts: [], pages: [{ id: 'p1', name: 'Page' }], igAccounts: [{ id: 'i1', username: 'ig' }], pagesRead: true },
});

describe('the six readiness steps, from stored facts', () => {
    it('there are six, in order', () => {
        assert.deepEqual(setupSteps(SETTINGS, true, READY).map((s) => s.id), ['token', 'account', 'payment', 'limits', 'permissions', 'assets']);
    });

    it('everything stored and good is 6 of 6 and ready', () => {
        const steps = setupSteps(SETTINGS, true, READY);
        assert.ok(steps.every((s) => s.state === 'done' && s.done && s.hintCode === null));
        assert.deepEqual(readinessOf(steps), { done: 6, total: 6, ready: true });
    });

    it('nothing stored: the settings are facts (limits done) but token, account, payment, permissions and Pages read "unchecked", never green', () => {
        const steps = setupSteps(SETTINGS, true, health());
        assert.deepEqual(Object.fromEntries(steps.map((s) => [s.id, s.state])), { token: 'unchecked', account: 'unchecked', payment: 'unchecked', limits: 'done', permissions: 'unchecked', assets: 'unchecked' });
        assert.deepEqual(readinessOf(steps), { done: 1, total: 6, ready: false });
        assert.ok(steps.filter((s) => s.state === 'unchecked').every((s) => s.done === false && typeof s.hintCode === 'string'));
    });

    it('the 22 Oct picture: a working token with no payment method, two Page permissions missing and no Page assigned is 3 of 6', () => {
        const h = health({
            account: { ...ACCOUNT, hasPaymentMethod: false },
            token: { health: 'ok', checkedAt: 'x', scopes: ['ads_management', 'ads_read', 'business_management'], missingScopes: [...PAGE_SCOPES] },
            assets: { adAccounts: [], pages: [], igAccounts: [], pagesRead: true },
        });
        const steps = setupSteps(SETTINGS, true, h);
        assert.deepEqual(Object.fromEntries(steps.map((s) => [s.id, s.state])), { token: 'done', account: 'done', payment: 'todo', limits: 'done', permissions: 'todo', assets: 'todo' });
        assert.deepEqual(steps.find((s) => s.id === 'permissions')?.missing, [...PAGE_SCOPES]);
        assert.equal(steps.find((s) => s.id === 'permissions')?.hintCode, 'permissions_missing');
        assert.equal(steps.find((s) => s.id === 'assets')?.hintCode, 'assets_missing');
        assert.deepEqual(readinessOf(steps), { done: 3, total: 6, ready: false });
    });

    it('a Page without an Instagram account is not enough', () => {
        const h = { ...READY, assets: { adAccounts: [], pages: [{ id: 'p1', name: 'Page' }], igAccounts: [], pagesRead: true } };
        assert.equal(states(SETTINGS, true, h).assets, 'todo');
    });

    it('a Pages read that failed is "unchecked", not "none assigned"', () => {
        const h = { ...READY, assets: { adAccounts: [], pages: [], igAccounts: [], pagesRead: false } };
        assert.equal(states(SETTINGS, true, h).assets, 'unchecked');
    });

    it('a Pages read Meta refused has its own hint (usually the Page permissions), and an old stored list with no flag and nothing in it is "not checked", not "none assigned"', () => {
        const refused = setupSteps(SETTINGS, true, { ...READY, assets: { adAccounts: [], pages: [], igAccounts: [], pagesRead: false } }).find((s) => s.id === 'assets');
        assert.deepEqual({ state: refused?.state, code: refused?.hintCode }, { state: 'unchecked', code: 'assets_unreadable' });
        const legacy = setupSteps(SETTINGS, true, { ...READY, assets: { adAccounts: [], pages: [], igAccounts: [] } }).find((s) => s.id === 'assets');
        assert.deepEqual({ state: legacy?.state, code: legacy?.hintCode }, { state: 'unchecked', code: 'assets_unchecked' });
        const legacyFull = setupSteps(SETTINGS, true, { ...READY, assets: { adAccounts: [], pages: [{ id: 'p', name: 'P' }], igAccounts: [{ id: 'i', username: 'u' }] } }).find((s) => s.id === 'assets');
        assert.equal(legacyFull?.state, 'done');
    });

    it('a token Meta refused fails the token step and leaves the permissions unchecked', () => {
        const s = states(SETTINGS, true, { ...READY, token: { ...READY.token, health: 'dead' } });
        assert.equal(s.token, 'todo');
        assert.equal(s.permissions, 'unchecked');
    });

    it('no token, no account id, an inactive account and a payment Meta did not state', () => {
        assert.equal(states(SETTINGS, false, READY).token, 'todo');
        assert.equal(states(SETTINGS, false, READY).assets, 'unchecked');
        assert.equal(states({ ...SETTINGS, adAccountId: null } as unknown as AdsSettings, true, READY).account, 'todo');
        assert.equal(states(SETTINGS, true, { ...READY, account: { ...ACCOUNT, statusLabel: 'disabled' } }).account, 'todo');
        assert.equal(states(SETTINGS, true, { ...READY, account: { ...ACCOUNT, hasPaymentMethod: null } }).payment, 'unchecked');
        assert.equal(states({ ...SETTINGS, monthlyCap: 0 } as unknown as AdsSettings, true, READY).limits, 'todo');
    });
});
