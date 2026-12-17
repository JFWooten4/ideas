import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createPublicKey, verify as verifyNode} from 'node:crypto';
import {readFile, stat, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {samplePdf, sampleMetadata} from '../examples/sample-pdf.mjs';
import {canonical, decodeCanonical, makeManifest, sha256, verifyBundle, verifyPublication, VERSION} from '../protocol.mjs';

const vector = await readFile(new URL('../examples/signed-vector.json', import.meta.url));
const textOf = value => new TextDecoder().decode(value);
const vectorBundle = () => decodeCanonical(vector);
const cliFile = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const cli = (...args) => execFileSync(process.execPath, [cliFile, ...args], {encoding: 'utf8'});
const failingCli = (...args) => spawnSync(process.execPath, [cliFile, ...args], {encoding: 'utf8'});

test('canonical v1 schema is bytes-exact and rejects duplicate or ambiguous JSON', () => {
  assert.equal(textOf(canonical({z: 10, a: 'Café', list: [true, null, '📄']})),
    '{"a":"Café","list":[true,null,"📄"],"z":10}');
  for (const bad of ['{"a":1,"a":1}', '{"a": 1}', '{"a":-0}', '{"a":1.2}', '{"a":"\\ud800"}']) {
    assert.throws(() => decodeCanonical(Buffer.from(bad)));
  }
  assert.throws(() => canonical({name: '\uD800'}), /Unicode/);
});

test('fixed public vector verifies via shared Web Crypto and Node’s OpenSSL API', async () => {
  const bundle = vectorBundle();
  const first = bundle.attestations[0];
  const report = await verifyBundle(samplePdf(), vector, [first.key_id]);
  assert.equal(report.document_sha256, '70b7fb6b277ee1f31234dfe62ffd4feb61963c7079662b8b6a38162a81644ffe');
  assert.equal(report.manifest.title, sampleMetadata.title);
  assert.deepEqual(report.signers.map(signer => [signer.role, signer.trusted]), [['author', true], ['witness', false]]);
  const message = canonical({
    domain: VERSION + '/attestation', sha256: report.manifest_sha256,
    key_id: first.key_id, role: first.role,
  });
  const key = createPublicKey({key: {kty: 'OKP', crv: 'Ed25519', x: first.public_key}, format: 'jwk'});
  assert(verifyNode(null, message, key, Buffer.from(first.signature, 'base64url')));
});

test('modified exact bytes, signed credits, role and signatures cannot be accepted', async () => {
  await assert.rejects(verifyBundle(samplePdf(2), vector), /does not match/);
  const modified = vectorBundle();
  modified.manifest.credits[0].name = 'Someone else';
  await assert.rejects(verifyBundle(samplePdf(), canonical(modified)), /Bad Ed25519 signature/);
  const roleSwap = vectorBundle();
  roleSwap.attestations[0].role = 'organization';
  await assert.rejects(verifyBundle(samplePdf(), canonical(roleSwap)), /Bad Ed25519 signature/);
  const damaged = vectorBundle();
  const sig = damaged.attestations[0].signature;
  damaged.attestations[0].signature = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
  await assert.rejects(verifyBundle(samplePdf(), canonical(damaged)), /Bad Ed25519 signature/);
  const duplicate = vectorBundle();
  duplicate.attestations.push(duplicate.attestations[0]);
  await assert.rejects(verifyBundle(samplePdf(), canonical(duplicate)), /Duplicate signer/);
});

test('metadata schema validates dates and does not accept credential-bearing source URLs', async () => {
  await assert.rejects(makeManifest(samplePdf(), {...sampleMetadata, compiled_at: '2026-02-30T04:00:00.000Z'}),
    /timestamp/);
  await assert.rejects(makeManifest(samplePdf(),
    {...sampleMetadata, source: {uri: 'https://me:secret@example.invalid/source', revision: 'tag'}}),
  /without credentials/);
});

test('CLI keygen, seal, attest, independent local publishing, verify and revision lookup', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'pdf-provenance-test-'));
  t.after(() => rm(parent, {recursive: true, force: true}));
  const f = name => join(parent, name);
  for (const name of ['author', 'witness', 'publisher', 'wrong']) {
    cli('keygen', '--private', f(`${name}.pem`), '--public', f(`${name}.json`));
  }
  const authorPin = JSON.parse(await readFile(f('author.json'))).key_id;
  const publisherPin = JSON.parse(await readFile(f('publisher.json'))).key_id;
  if (process.platform !== 'win32') assert.equal((await stat(f('publisher.pem'))).mode & 0o777, 0o600);
  await writeFile(f('pdf-1.pdf'), samplePdf());
  await writeFile(f('pdf-2.pdf'), samplePdf(2));
  await writeFile(f('metadata.json'), JSON.stringify(sampleMetadata));
  for (const revision of [1, 2]) {
    cli('seal', '--pdf', f(`pdf-${revision}.pdf`), '--metadata', f('metadata.json'), '--key', f('author.pem'),
      '--role', 'author', '--out', f(`seal-${revision}.json`));
  }
  const attArgs = ['attest', '--pdf', f('pdf-1.pdf'), '--bundle', f('seal-1.json'),
    '--key', f('witness.pem'), '--role', 'witness', '--out', f('attested.json')];
  cli(...attArgs);
  assert.notEqual(failingCli(...attArgs).status, 0, 'Must not overwrite previous output');
  assert.equal(await sha256(await readFile(f('pdf-1.pdf'))), await sha256(samplePdf()));
  const publish = (pdf, bundle, key, other = []) => ['publish', '--pdf', f(pdf), '--bundle', f(bundle),
    '--key', f(key), '--store', f('store'), ...other];
  const initial = JSON.parse(cli(...publish('pdf-1.pdf', 'attested.json', 'publisher.pem')));
  const trusted = JSON.parse(cli('resolve', '--id', initial.id, '--store', f('store'),
    '--trust', authorPin, '--trust', publisherPin));
  assert.equal(trusted.publication_id, initial.id);
  assert.equal(trusted.publisher.trusted, true);
  assert.deepEqual(trusted.signers.map(signer => signer.trusted), [true, false]);
  assert.deepEqual(new Uint8Array(await readFile(trusted.files.pdf)), samplePdf());
  const receipt = await readFile(trusted.files.receipt);
  const v1bundle = await readFile(f('attested.json'));
  await assert.rejects(verifyPublication(samplePdf(), v1bundle, receipt, [], '0'.repeat(64)), /ID does not match/);
  await assert.rejects(verifyPublication(samplePdf(), await readFile(f('seal-1.json')), receipt), /exact bundle/);
  const badPublisher = failingCli(...publish('pdf-2.pdf', 'seal-2.json', 'wrong.pem', ['--supersedes', initial.id]));
  assert.notEqual(badPublisher.status, 0);
  assert.match(badPublisher.stderr, /same document and publisher/);
  const revision = JSON.parse(cli(...publish('pdf-2.pdf', 'seal-2.json', 'publisher.pem', ['--supersedes', initial.id])));
  const newest = JSON.parse(cli('resolve', '--id', revision.id, '--store', f('store')));
  assert.equal(newest.publication.supersedes, initial.id);
  assert.notEqual(newest.document_sha256, trusted.document_sha256);
  assert.equal(newest.publisher.trusted, false);
  const stillVerifies = JSON.parse(cli('resolve', '--id', initial.id, '--store', f('store')));
  assert.equal(stillVerifies.document_sha256, trusted.document_sha256);
  const wrongBundle = failingCli('verify', '--pdf', f('pdf-2.pdf'), '--bundle', f('attested.json'));
  assert.notEqual(wrongBundle.status, 0);
  assert.match(wrongBundle.stderr, /PDF does not match/);
});
