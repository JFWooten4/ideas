/** Run the end-to-end local example with temporary keys and synthetic input. */
import {execFileSync} from 'node:child_process';
import {mkdtemp, writeFile, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {samplePdf, sampleMetadata} from './examples/sample-pdf.mjs';

const work = await mkdtemp(join(tmpdir(), 'pdf-provenance-demo-'));
const file = name => join(work, name);
const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...args],
  {encoding: 'utf8'});
const pdf = file('example.pdf');
const metadata = file('metadata.json');
const initial = file('author-bundle.json');
const signed = file('bundle.json');
const store = file('local-store');
await writeFile(pdf, samplePdf());
await writeFile(metadata, JSON.stringify(sampleMetadata));
for (const name of ['author', 'witness', 'publisher']) {
  cli('keygen', '--private', file(`${name}.pem`), '--public', file(`${name}.json`));
}
const author = JSON.parse(await readFile(file('author.json'), 'utf8')).key_id;
const publisher = JSON.parse(await readFile(file('publisher.json'), 'utf8')).key_id;
cli('seal', '--pdf', pdf, '--metadata', metadata, '--key', file('author.pem'), '--role', 'author', '--out', initial);
cli('attest', '--pdf', pdf, '--bundle', initial, '--key', file('witness.pem'), '--role', 'witness', '--out', signed);
const published = JSON.parse(cli('publish', '--pdf', pdf, '--bundle', signed, '--key', file('publisher.pem'), '--store', store));
const checked = JSON.parse(cli('resolve', '--id', published.id, '--store', store, '--trust', author, '--trust', publisher));
if (!checked.publisher.trusted || !checked.signers.some(signer => signer.role === 'author' && signer.trusted)) {
  throw new Error('Demo verification did not match trusted keys');
}
await writeFile(file('receipt.json'), await readFile(published.files.receipt), {flag: 'wx', mode: 0o600});
console.log(JSON.stringify({
  directory: work, pdf, bundle: signed, receipt: file('receipt.json'), publication: published.id,
  pdf_hash: checked.document_sha256, trust_pins: [author, publisher],
}, null, 2));
