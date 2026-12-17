#!/usr/bin/env node
import {createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID} from 'node:crypto';
import {lstat, open, mkdir, writeFile, link, unlink} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {
  MAX_JSON, MAX_PDF, PUBLICATION, attest, canonical, decodeCanonical, makeManifest,
  rawBase64, sha256, signPublication, verifyBundle, verifyPublication,
} from './protocol.mjs';

const help = `Local PDF provenance (Node 22 or newer)
  keygen  --private KEY.pem --public KEY.json
  seal    --pdf FILE.pdf --metadata META.json --key KEY.pem --role author --out BUNDLE.json
  attest  --pdf FILE.pdf --bundle BUNDLE.json --key KEY.pem --role witness --out NEW.json
  verify  --pdf FILE.pdf --bundle BUNDLE.json [--receipt RECEIPT.json] [--expect ID] [--trust FINGERPRINT ...]
  publish --pdf FILE.pdf --bundle BUNDLE.json --key KEY.pem --store DIRECTORY [--supersedes ID]
  resolve --store DIRECTORY --id ID [--trust FINGERPRINT ...]
Input PDFs are never modified. All writes are local and refuse to overwrite a file.`;

const idPattern = /^[a-f0-9]{64}$/;
function validId(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('Expected a SHA-256 identifier');
  return value;
}

async function readLimited(path, limit) {
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error('Invalid input file size or type');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await handle.read(bytes, {offset, length: bytes.length - offset, position: offset});
      if (!bytesRead) throw new Error('Input changed while reading');
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== bytes.length || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
      throw new Error('Input changed while reading');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function writer(path, contents) {
  await writeFile(path, contents, {flag: 'wx', mode: 0o600});
}

async function fileMissing(path) {
  try {
    await lstat(path);
    throw new Error('Refusing to overwrite an existing output file');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function loadSigner(path) {
  const privateKey = createPrivateKey(await readLimited(path, 64 * 1024));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 private key');
  const {x} = createPublicKey(privateKey).export({format: 'jwk'});
  return {public_key: x, privateKey: await crypto.subtle.importKey('pkcs8',
    privateKey.export({format: 'der', type: 'pkcs8'}), {name: 'Ed25519'}, false, ['sign'])};
}

function objectPath(store, id, type) {
  return join(resolve(store), type, validId(id));
}

async function writeImmutable(store, bytes, type) {
  const id = await sha256(bytes);
  const destination = objectPath(store, id, type);
  const directory = join(resolve(store), type);
  await mkdir(directory, {recursive: true, mode: 0o700});
  const temporary = join(directory, `.tmp-${randomUUID()}`);
  await writer(temporary, bytes);
  try {
    await link(temporary, destination);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await readLimited(destination, bytes.length)).equals(Buffer.from(bytes))) {
      throw new Error('Existing object does not match its content address');
    }
  } finally {
    await unlink(temporary);
  }
  return {id, path: destination};
}

async function lookup(store, id, pins) {
  const receiptPath = objectPath(store, id, 'records');
  const receipt = await readLimited(receiptPath, MAX_JSON);
  if (await sha256(receipt) !== id) throw new Error('Publication ID does not match');
  const {record} = decodeCanonical(receipt);
  const pdfPath = objectPath(store, record?.document_sha256, 'objects');
  const bundlePath = objectPath(store, record?.bundle_sha256, 'objects');
  const pdf = await readLimited(pdfPath, MAX_PDF);
  const bundle = await readLimited(bundlePath, MAX_JSON);
  const proof = await verifyPublication(pdf, bundle, receipt, pins, id);
  return {...proof, files: {pdf: pdfPath, bundle: bundlePath, receipt: receiptPath}};
}

function required(values, ...names) {
  for (const name of names) if (!values[name]) throw new Error(`Missing --${name}`);
}

const definitions = {
  keygen: ['private', 'public'],
  seal: ['pdf', 'metadata', 'key', 'role', 'out'],
  attest: ['pdf', 'bundle', 'key', 'role', 'out'],
  verify: ['pdf', 'bundle', 'receipt', 'expect', 'trust'],
  publish: ['pdf', 'bundle', 'key', 'store', 'supersedes'],
  resolve: ['id', 'store', 'trust'],
};

async function main([command, ...args]) {
  if (!command || command === '--help' || command === 'help') {
    console.log(help);
    return;
  }
  if (!Object.hasOwn(definitions, command)) throw new Error('Unknown command. Run with --help.');
  const options = Object.fromEntries(definitions[command].map(
    name => [name, {type: 'string', ...(name === 'trust' ? {multiple: true} : {})}],
  ));
  const {values: v} = parseArgs({args, options, strict: true, allowPositionals: false});
  if (command === 'keygen') {
    required(v, 'private', 'public');
    if (resolve(v.private) === resolve(v.public)) throw new Error('Use separate private and public output files');
    await Promise.all([fileMissing(v.private), fileMissing(v.public)]);
    const {privateKey, publicKey} = generateKeyPairSync('ed25519');
    const {x} = publicKey.export({format: 'jwk'});
    const keyId = await sha256(rawBase64(x, 32));
    await writer(v.private, privateKey.export({format: 'pem', type: 'pkcs8'}));
    await writer(v.public, canonical({algorithm: 'Ed25519', public_key: x, key_id: keyId}));
    console.log(keyId);
    return;
  }
  if (command === 'resolve') {
    required(v, 'store', 'id');
    console.log(JSON.stringify(await lookup(v.store, v.id, v.trust ?? []), null, 2));
    return;
  }
  required(v, 'pdf');
  const pdf = await readLimited(v.pdf, MAX_PDF);
  if (command === 'seal') {
    required(v, 'metadata', 'key', 'role', 'out');
    const metadata = JSON.parse(await readLimited(v.metadata, MAX_JSON));
    const manifest = await makeManifest(pdf, metadata);
    const proof = await attest(manifest, await loadSigner(v.key), v.role);
    const bundle = canonical({manifest, attestations: [proof]});
    await verifyBundle(pdf, bundle);
    await writer(v.out, bundle);
    console.log(manifest.artifact.sha256);
    return;
  }
  required(v, 'bundle');
  const bundle = await readLimited(v.bundle, MAX_JSON);
  if (command === 'verify') {
    if (v.expect && !v.receipt) throw new Error('--expect needs --receipt');
    const result = v.receipt
      ? await verifyPublication(pdf, bundle, await readLimited(v.receipt, MAX_JSON), v.trust ?? [],
        v.expect ? validId(v.expect) : null)
      : await verifyBundle(pdf, bundle, v.trust ?? []);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  required(v, 'key');
  const verified = await verifyBundle(pdf, bundle);
  const signer = await loadSigner(v.key);
  if (command === 'attest') {
    required(v, 'role', 'out');
    const signed = decodeCanonical(bundle);
    const proof = await attest(signed.manifest, signer, v.role);
    const next = canonical({...signed, attestations: [...signed.attestations, proof]});
    await verifyBundle(pdf, next);
    await writer(v.out, next);
    console.log(verified.document_sha256);
    return;
  }

  required(v, 'store');
  const bundleHash = await sha256(bundle);
  if (v.supersedes) {
    const prior = await lookup(v.store, v.supersedes, []);
    const publisher = await sha256(rawBase64(signer.public_key, 32));
    if (prior.publication.document_id !== verified.manifest.document_id || prior.publisher.key_id !== publisher ||
        prior.publication.bundle_sha256 === bundleHash) {
      throw new Error('Predecessor must be a different bundle for the same document and publisher');
    }
  }
  const record = {
    format: PUBLICATION, document_id: verified.manifest.document_id, document_sha256: verified.document_sha256,
    bundle_sha256: bundleHash, manifest_sha256: verified.manifest_sha256,
    published_at: new Date().toISOString(), supersedes: v.supersedes ?? null,
  };
  const receipt = await signPublication(record, signer);
  await verifyPublication(pdf, bundle, receipt);
  const pdfObject = await writeImmutable(v.store, pdf, 'objects');
  const bundleObject = await writeImmutable(v.store, bundle, 'objects');
  const receiptObject = await writeImmutable(v.store, receipt, 'records');
  console.log(JSON.stringify({id: receiptObject.id, files: {
    pdf: pdfObject.path, bundle: bundleObject.path, receipt: receiptObject.path,
  }}, null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(`pdf-provenance: ${error.message}`);
  process.exitCode = 1;
});
