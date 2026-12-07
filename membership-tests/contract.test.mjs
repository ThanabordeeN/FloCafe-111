import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  claimFromUrl, cleanMemberUrl, memberRequest, MemberError, parseMember, parseClaim, parseRedeem,
} from '../membership-web/contract.mjs';

const claim = '00000000-0000-4000-8000-000000000000';
const origin = 'https://member.example/';
const withState = (s) => origin + '?liff.state=' + encodeURIComponent(s);

test('receipt survives LIFF secondary redirect without accepting a cross-origin state', () => {
  assert.equal(claimFromUrl(origin + '#claim=' + claim), claim);
  assert.equal(claimFromUrl(origin + '?claim=' + claim), claim);
  assert.equal(claimFromUrl(withState('/#claim=' + claim)), claim);
  assert.equal(claimFromUrl(withState('/?claim=' + claim)), claim);
  assert.equal(claimFromUrl(withState('?claim=' + claim)), claim);
  for (const value of [
    withState('//other.example/?claim=' + claim),
    withState('/\\other.example/?claim=' + claim),
    withState('/not-member/?claim=' + claim),
    withState('https://other.example/?claim=' + claim),
    origin + '?claim=<script>',
  ]) assert.equal(claimFromUrl(value), null);
  assert.equal(cleanMemberUrl(origin + '?access_token=discard#url'), origin);
});

test('only same-origin member API path receives an ephemeral bearer token', async () => {
  const mock = async (url, init) => {
    assert.equal(url, '/v1/membership/claims');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.headers.Authorization, 'Bearer synthetic-token');
    assert.deepEqual(JSON.parse(init.body), { token: claim });
    return Response.json({ status: 'claimed', pointsEarned: 5, points: 5 });
  };
  assert.deepEqual(parseClaim(await memberRequest('claim', 'synthetic-token', { token: claim }, mock)),
    { status: 'claimed', pointsEarned: 5, points: 5 });
  await assert.rejects(memberRequest('constructor', 'token', {}, mock), { code: 'invalid_input' });
  await assert.rejects(memberRequest('me', null, undefined, mock), { code: 'invalid_line_token' });
});

test('invalid response stays an error, network failure is not an award, redeem code does not change points', async () => {
  await assert.rejects(memberRequest('claim', 'token', {}, () => { throw new Error('network'); }),
    { code: 'offline' });
  await assert.rejects(memberRequest('claim', 'token', {},
    async () => Response.json({ error: 'claim_unavailable' }, { status: 409 })),
    { code: 'claim_unavailable', status: 409 });
  assert.throws(() => parseClaim({ status: 'claimed', pointsEarned: 4 }), MemberError);
  assert.throws(() => parseMember({ member: { name: 'A', points: -1 } }), MemberError);
  assert.deepEqual(parseMember({ member: null }), null);
  assert.equal(parseMember({ member: { name: 'A', points: 1.25 } }).points, 1.25);
  assert.throws(() => parseRedeem({ code: '<img>', expiresAt: '2099-01-01' }), MemberError);
  assert.deepEqual(parseRedeem({ code: '111-RED', expiresAt: '2099-01-01', points: 999 }),
    { code: '111-RED', expiresAt: '2099-01-01' });
});
