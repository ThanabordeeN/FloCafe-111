const CLAIM_RE = /^[A-Za-z0-9_-]{16,128}$/;
const PATH = '/v1/membership';

export function validClaim(value) {
  return typeof value === 'string' && CLAIM_RE.test(value) ? value : null;
}

export function claimFromUrl(value) {
  const url = new URL(value);
  const direct = validClaim(new URLSearchParams(url.hash.slice(1)).get('claim')) ||
    validClaim(url.searchParams.get('claim'));
  if (direct) return direct;
  const state = url.searchParams.get('liff.state');
  if (!state || state.length > 512 || !/^(?:\/\??|\?)/.test(state) || state.startsWith('//')) return null;
  const embedded = new URL(state, url.origin);
  return embedded.origin === url.origin && embedded.pathname === url.pathname
    ? validClaim(new URLSearchParams(embedded.hash.slice(1)).get('claim')) || validClaim(embedded.searchParams.get('claim'))
    : null;
}

export function cleanMemberUrl(value) {
  const url = new URL(value);
  return url.origin + url.pathname;
}

export function validPoints(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function validBalance(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function parseMember(data) {
  if (data?.member === null) return null;
  const member = data?.member;
  if (!member || typeof member.name !== 'string' || !validBalance(member.points)) throw new MemberError('internal_error');
  return { name: member.name, points: member.points };
}

export class MemberError extends Error {
  constructor(code, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const ROUTES = Object.freeze({ me: '/me', enroll: '/enroll', claim: '/claims', redeem: '/redeem-codes' });

export async function memberRequest(action, idToken, payload, request = fetch) {
  if (!Object.hasOwn(ROUTES, action)) throw new MemberError('invalid_input');
  if (typeof idToken !== 'string' || !idToken) throw new MemberError('invalid_line_token', 401);
  let response;
  try {
    response = await request(PATH + ROUTES[action], {
      method: action === 'me' ? 'GET' : 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: {
        Authorization: 'Bearer ' + idToken,
        Accept: 'application/json',
        ...(payload !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(payload !== undefined && { body: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new MemberError('offline');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new MemberError(typeof data?.error === 'string' ? data.error : 'internal_error', response.status);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new MemberError('internal_error');
  return data;
}

export function parseClaim(data) {
  if (!['claimed', 'already_claimed'].includes(data?.status) ||
      !validPoints(data.pointsEarned) || !validBalance(data.points)) throw new MemberError('internal_error');
  return { status: data.status, pointsEarned: data.pointsEarned, points: data.points };
}

export function parseRedeem(data) {
  if (typeof data?.code !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(data.code) ||
      typeof data?.expiresAt !== 'string' || !Number.isFinite(Date.parse(data.expiresAt))) {
    throw new MemberError('internal_error');
  }
  return { code: data.code, expiresAt: data.expiresAt };
}
