# PDF-magic provenance prototype

A standalone reference implementation for [Ideas #5](https://github.com/JFWooten4/ideas/issues/5). Seal an already compiled PDF, add independent signatures, inspect it in a local browser, and publish/resolve a signed receipt in a filesystem content-addressed store. No PDF bytes change after compilation. This PR doesn't change the PDF-magic Compiler or Viewer repositories and doesn't select or deploy a public storage backend.

## Try it locally

Use Node.js 22 or newer. No packages or accounts are needed.

```sh
cd pdf-magic-provenance
node --test tests/*.test.mjs
node demo.mjs
node serve.mjs
```

The demo creates a valid **synthetic** PDF and disposable author, witness, and publisher keys in a new temporary directory. It seals and attests the file, publishes it to a local store, and resolves the receipt back to its exact bytes. It prints the PDF, bundle and receipt paths and the trust fingerprints. Do not use the demo keys elsewhere; delete the directory after testing.

Open [the local verification viewer](http://127.0.0.1:8787). Select the PDF and the bundle; add the receipt and expected publication ID to check the published record. Supply the printed author and publisher fingerprints to see which valid signatures match trusted keys. Leave the trust field blank to see unpinned signatures. The viewer works only where Web Crypto supports Ed25519 and does not upload, embed, or execute any selected PDF. The server binds only to loopback, serves an explicit list of static files, and doesn't open the store or private keys. Use the command-line verifier if your browser doesn't support Ed25519.

## Use another PDF locally

```sh
node cli.mjs keygen --private /private/path/author.pem --public /private/path/author-key.json
node cli.mjs seal --pdf paper.pdf --metadata metadata.json --key /private/path/author.pem --role author --out paper.provenance.json
node cli.mjs verify --pdf paper.pdf --bundle paper.provenance.json --trust PUBLIC_KEY_FINGERPRINT
```

Only use a local, authorized PDF. Keep private keys outside version control and any web-serving directory. This prototype generates unencrypted local PEM files with restrictive permissions on platforms that honor Unix file modes; don't use it as production key custody. The key identity source is the pinned public-key fingerprint, not a filename, a PDF email address, a GitHub username, or the fact that a signature verifies. Obtain expected fingerprints through an independent, trusted channel. You can copy the exact file hash from the browser; that value is not an authorship assertion by itself.

Metadata describes the file before sealing. For example:

```json
{
  "document_id": "example-paper",
  "title": "Example paper",
  "credits": [{"name": "Example Author", "role": "author"}],
  "compiler": "PDF-magic Compiler / example-build-id",
  "compiled_at": "2026-12-17T04:00:00.000Z",
  "source": {"uri": "https://example.invalid/repository", "revision": "example-commit-or-tag"}
}
```

Use `"source": null` when no public source reference is available. The time, build identifier, source revision, and human credits are **signed claims**, not independently authenticated facts. Don't put private repositories, unpublished contributor names, or draft metadata in a record you intend to distribute.

Independent contributors can run `cli.mjs attest` to create a **new bundle** with another signature while leaving the PDF and old bundle untouched. A publisher can run `cli.mjs publish` with a separate key and `cli.mjs resolve` to look up a receipt by ID. Use `node cli.mjs --help` for exact arguments. Every command operates on local paths and refuses to replace an existing output.

## Bytes and verification

- Format version: `pdf-magic-provenance/v1`. The finished PDF is hashed **as-is** with SHA-256. The hash and exact byte length go in a detached manifest, so the PDF never contains its own signature or digest. The verifier checks the hash and length, but does not validate PDF rendering or its internal semantics.
- The manifest, bundle and receipt use UTF-8 canonical JSON without a BOM, whitespace padding or final newline. V1 uses the [RFC 8785 canonical serialization](https://www.rfc-editor.org/rfc/rfc8785) for its safe-integer schema subset: sorted object fields, unchanged array order, and valid Unicode without normalization. Unrecognized fields, noncanonical data and duplicate object keys are rejected. The code defines all required fields; [the fixed public test vector](examples/signed-vector.json) pairs with the synthetic PDF from [the fixture generator](examples/sample-pdf.mjs).
- An [RFC 8032 Ed25519](https://www.rfc-editor.org/rfc/rfc8032) signature covers canonical JSON of `{domain, sha256, key_id, role}`. For an attestation, the domain is `pdf-magic-provenance/v1/attestation`, and the digest is the canonical manifest hash. This binds both role and key to the exact manifest. Public keys and signatures use unpadded base64url of 32 and 64 bytes; `key_id` is lowercase SHA-256 of the raw 32-byte public key. Multiple independent signers can share the same PDF and manifest; repeat signatures by one key are rejected.
- The publisher receipt contains a signed record of the document ID, exact PDF and bundle digests, manifest digest, claimed publication time and optional prior receipt ID. Its proof uses the separate `pdf-magic-publication/v1/receipt` domain. SHA-256 over the entire canonical receipt is the publication ID. The local store maps the digests back to the exact bytes and verifies them on read.
- A new receipt may **supersede** an existing receipt in the same store for the same document ID and publisher key, using `--supersedes`. This supports both a revised PDF and additional attestations over the same PDF. The original record remains resolvable. No mutable “latest” pointer, trusted clock, publisher key rotation, or revocation is included.
- A valid signature says the holder of a key signed the bound claims; a trust pin records a verifier's prior choice, not proof of a real-world identity. The CLI always reports pin matches separately from cryptographic validity. A nonzero verification exit means the input couldn't be verified, not that a particular trusted identity was absent. Consumers requiring a pinned author or publisher must check its `trusted` result.

## What a later product integration still needs

The filesystem store proves exact-byte linking and local receipt resolution, not long-term availability, independent timestamping, globally authoritative publication, legal signature status, or nonrepudiation. A remote adapter would need an approved publication authority, independent storage or anchoring, discovery, privacy and abuse review, real key management, and a reliable strategy for revisions. Compiler emission and native Viewer integration can share the format and vector here, after review. No files are sent to any third-party gateway by this prototype.
