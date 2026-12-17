import {MAX_JSON, MAX_PDF, sha256, verifyBundle, verifyPublication} from './protocol.mjs';

const element = id => document.getElementById(id);
const verify = element('verify');
const copy = element('copy');
const results = element('result');
const status = element('status');
let displayedHash = null;

function field(name, value) {
  const term = document.createElement('dt');
  const definition = document.createElement('dd');
  term.textContent = name;
  definition.textContent = value;
  results.append(term, definition);
}

async function file(id, limit) {
  const selected = element(id).files[0];
  if (!selected) return null;
  if (selected.size < 1 || selected.size > limit) throw new Error('A selected file exceeds the size limit or is empty.');
  return new Uint8Array(await selected.arrayBuffer());
}

for (const id of ['pdf', 'bundle', 'receipt', 'expected', 'pins']) {
  element(id).addEventListener('input', () => {
    displayedHash = null;
    results.replaceChildren();
    copy.disabled = true;
    status.textContent = 'Selections changed. Verify again.';
  });
}

verify.addEventListener('click', async () => {
  const inputs = ['pdf', 'bundle', 'receipt', 'expected', 'pins'].map(element);
  inputs.forEach(input => { input.disabled = true; });
  verify.disabled = true;
  copy.disabled = true;
  displayedHash = null;
  results.replaceChildren();
  status.textContent = 'Checking exact bytes and signatures locally…';
  try {
    if (!globalThis.crypto?.subtle) throw new Error('This viewer requires Web Crypto on a secure origin, such as localhost.');
    const pdf = await file('pdf', MAX_PDF);
    if (!pdf || String.fromCharCode(...pdf.subarray(0, 5)) !== '%PDF-') throw new Error('Select a PDF file.');
    const bundle = await file('bundle', MAX_JSON);
    const receipt = await file('receipt', MAX_JSON);
    const expected = element('expected').value.trim();
    const pins = element('pins').value.trim().split(/\s+/).filter(Boolean);
    displayedHash = await sha256(pdf);
    field('PDF SHA-256', displayedHash);
    copy.disabled = typeof navigator.clipboard?.writeText !== 'function';
    if (expected && !/^[a-f0-9]{64}$/.test(expected)) throw new Error('Expected publication ID must be a SHA-256 digest.');
    if ((expected || receipt) && !bundle) throw new Error('A publication check also requires the signed bundle.');
    if (expected && !receipt) throw new Error('Select the expected publication receipt.');
    if (!bundle) {
      status.textContent = 'Hash only. No claim or signature was verified.';
      return;
    }
    const valid = receipt
      ? await verifyPublication(pdf, bundle, receipt, pins, expected || null)
      : await verifyBundle(pdf, bundle, pins);
    status.textContent = valid.signers.some(signer => signer.trusted)
      ? 'PDF and signatures match. At least one signer matches a supplied fingerprint.'
      : 'PDF and signatures match, but no signer identity is trusted by this viewer.';
    field('Document ID', valid.manifest.document_id);
    field('Title (signed claim)', valid.manifest.title);
    field('Compilation time and build (signed claims)', `${valid.manifest.compiled_at} · ${valid.manifest.compiler}`);
    field('Credits (signed claims, not identity proofs)', valid.manifest.credits.map(
      credit => `${credit.name} · ${credit.role}`,
    ).join('\n') || 'None');
    field('Manifest SHA-256', valid.manifest_sha256);
    for (const signer of valid.signers) {
      field(`Signer: ${signer.role}`, `${signer.key_id}\n${signer.trusted ? 'Fingerprint matches supplied trust pins.' : 'Valid signature; key not pinned.'}`);
    }
    if (valid.manifest.source) {
      field('Source (signed claim)', `${valid.manifest.source.uri}\n${valid.manifest.source.revision}`);
    }
    if (valid.publication) {
      field('Publication ID', valid.publication_id);
      field('Receipt signer', `${valid.publisher.key_id}\n${valid.publisher.trusted ? 'Fingerprint matches supplied trust pins.' : 'Valid publisher signature; key not pinned.'}`);
      field('Publication time (signed claim)', valid.publication.published_at);
      field('Supersedes (signed claim)', valid.publication.supersedes || 'None');
    }
  } catch (error) {
    status.textContent = `Not verified: ${error.message}`;
  } finally {
    inputs.forEach(input => { input.disabled = false; });
    verify.disabled = false;
  }
});

copy.addEventListener('click', async () => {
  if (displayedHash) {
    try {
      await navigator.clipboard.writeText(displayedHash);
      copy.textContent = 'Copied PDF hash';
      setTimeout(() => { copy.textContent = 'Copy PDF hash'; }, 1400);
    } catch {
      copy.textContent = 'Select the hash to copy it';
    }
  }
});
