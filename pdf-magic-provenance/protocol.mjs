/** Versioned, detached PDF provenance. Shared by Node and the browser. */
export const VERSION = 'pdf-magic-provenance/v1';
export const PUBLICATION = 'pdf-magic-publication/v1';
export const MAX_PDF = 256 * 1024 * 1024;
export const MAX_JSON = 1024 * 1024;
const ROLES = new Set(['author', 'editor', 'contributor', 'attester', 'publisher', 'witness', 'organization']);
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const fingerprint = /^[a-f0-9]{64}$/;
const documentId = /^[a-z0-9][a-z0-9._-]{1,127}$/;

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function utf8String(value) {
  // With the u flag the character class cannot match a complete surrogate pair.
  return typeof value === 'string' && !/[\uD800-\uDFFF]/u.test(value);
}

function writeCanonical(value, depth = 0) {
  invariant(depth <= 32, 'JSON nesting exceeds the format limit');
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    invariant(Number.isSafeInteger(value) && !Object.is(value, -0), 'Expected an exact JSON integer');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    invariant(utf8String(value), 'Invalid Unicode string');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const result = [];
    for (let index = 0; index < value.length; index++) {
      invariant(Object.hasOwn(value, index), 'Sparse JSON arrays are not allowed');
      result.push(writeCanonical(value[index], depth + 1));
    }
    return `[${result.join(',')}]`;
  }
  invariant(value && Object.getPrototypeOf(value) === Object.prototype, 'Expected a JSON value');
  return `{${Object.keys(value).sort().map(key => {
    invariant(utf8String(key), 'Invalid Unicode object key');
    return `${JSON.stringify(key)}:${writeCanonical(value[key], depth + 1)}`;
  }).join(',')}}`;
}

/** RFC 8785 serialization for the v1 schema's safe-integer JSON subset. */
export const canonical = value => encoder.encode(writeCanonical(value));

export function decodeCanonical(bytes) {
  invariant(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= MAX_JSON, 'Invalid JSON size');
  const text = decoder.decode(bytes);
  const value = JSON.parse(text);
  invariant(writeCanonical(value) === text, 'Noncanonical JSON (or duplicate field)');
  return value;
}

function hasFields(object, fields) {
  return object && Object.getPrototypeOf(object) === Object.prototype &&
    Object.keys(object).length === fields.length && fields.every(key => Object.hasOwn(object, key));
}

function label(value) {
  return utf8String(value) && value.length >= 1 && value.length <= 256 &&
    value.trim().length > 0 && !/[\u0000-\u001f\u007f]/u.test(value);
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString() === value;
}

export function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function rawBase64(value, expectedLength) {
  invariant(typeof value === 'string' && value.length === Math.ceil(expectedLength * 4 / 3) &&
    /^[A-Za-z0-9_-]+$/.test(value), 'Invalid base64url encoding');
  const decoded = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0));
  invariant(decoded.length === expectedLength && base64url(decoded) === value, 'Invalid base64url field length');
  return decoded;
}

export async function sha256(bytes) {
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), value => value.toString(16).padStart(2, '0')).join('');
}

function manifestShape(manifest) {
  invariant(hasFields(manifest, ['format', 'document_id', 'artifact', 'title', 'credits',
    'source', 'compiler', 'compiled_at']), 'Invalid manifest fields');
  invariant(manifest.format === VERSION && typeof manifest.document_id === 'string' &&
    documentId.test(manifest.document_id), 'Unsupported manifest version or document ID');
  invariant(label(manifest.title) && label(manifest.compiler) && timestamp(manifest.compiled_at),
    'Invalid title, build label or compilation timestamp');
  const artifact = manifest.artifact;
  invariant(hasFields(artifact, ['algorithm', 'sha256', 'bytes']) && artifact.algorithm === 'sha-256' &&
    typeof artifact.sha256 === 'string' && fingerprint.test(artifact.sha256) &&
    Number.isSafeInteger(artifact.bytes) && artifact.bytes >= 5 && artifact.bytes <= MAX_PDF,
  'Invalid PDF artifact descriptor');
  invariant(Array.isArray(manifest.credits) && manifest.credits.length <= 64, 'Invalid credits list');
  for (const credit of manifest.credits) {
    invariant(hasFields(credit, ['name', 'role']) && label(credit.name) && ROLES.has(credit.role), 'Invalid credit');
  }
  if (manifest.source !== null) {
    invariant(hasFields(manifest.source, ['uri', 'revision']) && label(manifest.source.uri) &&
      label(manifest.source.revision), 'Invalid source record');
    const url = new URL(manifest.source.uri);
    invariant(url.protocol === 'https:' && !url.username && !url.password, 'Source URI must be HTTPS without credentials');
  }
}

function pdfShape(pdf) {
  invariant(pdf instanceof Uint8Array && pdf.length >= 5 && pdf.length <= MAX_PDF &&
    String.fromCharCode(...pdf.subarray(0, 5)) === '%PDF-', 'Expected a PDF file of at most 256 MiB');
}

export async function makeManifest(pdf, metadata) {
  pdfShape(pdf);
  invariant(hasFields(metadata, ['document_id', 'title', 'credits', 'source', 'compiler', 'compiled_at']),
    'Invalid metadata fields');
  const manifest = {...metadata, format: VERSION,
    artifact: {algorithm: 'sha-256', sha256: await sha256(pdf), bytes: pdf.length}};
  manifestShape(manifest);
  return manifest;
}

function validatePins(pins) {
  invariant(Array.isArray(pins) && pins.every(pin => typeof pin === 'string' && fingerprint.test(pin)),
    'Trust pins must be SHA-256 public-key fingerprints');
}

async function keyFrom(publicKey, keyId) {
  const raw = rawBase64(publicKey, 32);
  invariant(typeof keyId === 'string' && fingerprint.test(keyId) && await sha256(raw) === keyId,
    'Public key fingerprint does not match');
  return crypto.subtle.importKey('raw', raw, {name: 'Ed25519'}, false, ['verify']);
}

function proofMessage(domain, hash, keyId, role) {
  return canonical({domain, sha256: hash, key_id: keyId, role});
}

export async function signHash(domain, hash, signer, role) {
  const publicKey = signer.public_key;
  const keyId = await sha256(rawBase64(publicKey, 32));
  invariant(ROLES.has(role) && typeof hash === 'string' && fingerprint.test(hash), 'Invalid signing input');
  const message = proofMessage(domain, hash, keyId, role);
  const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', signer.privateKey, message));
  const proof = {algorithm: 'Ed25519', role, public_key: publicKey, key_id: keyId, signature: base64url(signature)};
  await checkProof(proof, domain, hash);
  return proof;
}

async function checkProof(proof, domain, hash) {
  invariant(hasFields(proof, ['algorithm', 'role', 'public_key', 'key_id', 'signature']) &&
    proof.algorithm === 'Ed25519' && ROLES.has(proof.role), 'Unsupported signature format');
  const key = await keyFrom(proof.public_key, proof.key_id);
  const signature = rawBase64(proof.signature, 64);
  invariant(await crypto.subtle.verify('Ed25519', key, signature,
    proofMessage(domain, hash, proof.key_id, proof.role)), 'Bad Ed25519 signature');
}

export async function attest(manifest, signer, role) {
  manifestShape(manifest);
  return signHash(VERSION + '/attestation', await sha256(canonical(manifest)), signer, role);
}

export async function verifyBundle(pdf, bytes, pins = []) {
  pdfShape(pdf);
  validatePins(pins);
  const bundle = decodeCanonical(bytes);
  invariant(hasFields(bundle, ['manifest', 'attestations']) && Array.isArray(bundle.attestations) &&
    bundle.attestations.length > 0 && bundle.attestations.length <= 32, 'Invalid attestation bundle');
  manifestShape(bundle.manifest);
  const actual = await sha256(pdf);
  invariant(actual === bundle.manifest.artifact.sha256 && pdf.length === bundle.manifest.artifact.bytes,
    'PDF does not match the signed manifest');
  const manifestHash = await sha256(canonical(bundle.manifest));
  const signers = [];
  const seen = new Set();
  for (const proof of bundle.attestations) {
    await checkProof(proof, VERSION + '/attestation', manifestHash);
    invariant(!seen.has(proof.key_id), 'Duplicate signer');
    seen.add(proof.key_id);
    signers.push({role: proof.role, key_id: proof.key_id, public_key: proof.public_key,
      trusted: pins.includes(proof.key_id)});
  }
  return {manifest: bundle.manifest, document_sha256: actual, manifest_sha256: manifestHash, signers};
}

function publicationShape(record) {
  invariant(hasFields(record, ['format', 'document_id', 'document_sha256', 'manifest_sha256',
    'bundle_sha256', 'published_at', 'supersedes']) && record.format === PUBLICATION &&
    typeof record.document_id === 'string' && documentId.test(record.document_id) &&
    timestamp(record.published_at), 'Invalid publication record');
  for (const digest of [record.document_sha256, record.manifest_sha256, record.bundle_sha256]) {
    invariant(typeof digest === 'string' && fingerprint.test(digest), 'Invalid publication digest');
  }
  invariant(record.supersedes === null || typeof record.supersedes === 'string' &&
    fingerprint.test(record.supersedes), 'Invalid publication predecessor');
}

export async function signPublication(record, signer) {
  publicationShape(record);
  const proof = await signHash(PUBLICATION + '/receipt', await sha256(canonical(record)), signer, 'publisher');
  return canonical({record, proof});
}

export async function verifyPublication(pdf, bundle, receipt, pins = [], expectedId = null) {
  const publicationId = await sha256(receipt);
  invariant(expectedId === null || publicationId === expectedId, 'Publication ID does not match');
  const envelope = decodeCanonical(receipt);
  invariant(hasFields(envelope, ['record', 'proof']), 'Invalid publication envelope');
  const {record, proof} = envelope;
  publicationShape(record);
  invariant(proof?.role === 'publisher', 'Receipt is not a publisher signature');
  await checkProof(proof, PUBLICATION + '/receipt', await sha256(canonical(record)));
  const verified = await verifyBundle(pdf, bundle, pins);
  invariant(record.document_id === verified.manifest.document_id &&
    record.document_sha256 === verified.document_sha256 &&
    record.manifest_sha256 === verified.manifest_sha256 &&
    record.bundle_sha256 === await sha256(bundle), 'Publication does not describe this exact bundle');
  return {...verified, publication_id: publicationId, publication: record,
    publisher: {key_id: proof.key_id, public_key: proof.public_key, trusted: pins.includes(proof.key_id)}};
}
